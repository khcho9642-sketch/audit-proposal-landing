"""Prepare a Cloudflare Pages upload directory from the matching production snapshot."""

import argparse
import fnmatch
import json
import os
import re
import shutil
from pathlib import Path


PROJECT = Path(__file__).resolve().parents[1]
WORKER = Path("workers/email-request/worker.mjs")
FUNCTIONS = {
    Path("functions/api/internal-control-inquiry.js"),
    Path("functions/api/proposal-inquiry.js"),
}
ROUTE = "/email-request"
ADAPTER = """import { handleEmailRequest } from '../workers/email-request/worker.mjs';

export function onRequest({ request }) {
  return handleEmailRequest(request);
}
"""


def checked_file(source, path):
    resolved = path.resolve(strict=True)
    if resolved != path or not resolved.is_relative_to(source) or not resolved.is_file():
        raise ValueError(f"예상하지 않은 파일 경로: {path}")
    return path.relative_to(source)


def dependencies(source, entry, seen):
    """Preserve explicit relative JS imports; stop on unfamiliar bundling requirements."""
    if entry in seen:
        return
    seen.add(entry)
    if entry.suffix == ".json":
        return
    code = (source / entry).read_text(encoding="utf-8-sig")
    if re.search(r"\b(import\s*\(|require\s*\(|import\.meta\b)", code):
        raise ValueError(f"동적 모듈 의존성의 빌드 구성을 확인해 주세요: {entry}")
    modules = re.findall(r"""\b(?:from\s*|import\s*)["']([^"']+)["']""", code)
    for module in modules:
        relative = Path(module)
        # The copy plan is limited to the site tree. Private deployment inputs never enter public/.
        if not module.startswith(("./", "../")) or relative.suffix not in {".js", ".mjs", ".json"}:
            raise ValueError(f"별도 번들 구성이 필요한 모듈: {entry} -> {module}")
        target = Path(os.path.normpath(source / entry.parent / relative))
        dependencies(source, checked_file(source, target), seen)


def prepare(source, stage):
    source = source.resolve(strict=True)
    stage = stage.resolve()
    if stage.is_relative_to(source) or source.is_relative_to(stage):
        raise ValueError("원본과 스테이징은 서로 독립된 폴더여야 합니다.")
    if stage.exists() and (not stage.is_dir() or any(stage.iterdir())):
        raise ValueError("비어 있는 스테이징 폴더를 지정해 주세요.")

    public = source / "public"
    if not (public / "index.html").is_file():
        raise ValueError("운영 사본의 public/index.html을 찾을 수 없습니다.")
    for name in ("_worker.js", "email-request", "email-request.html"):
        if (public / name).exists():
            raise ValueError(f"기존 배포 경로를 확인해 주세요: public/{name}")
    files = set()
    for path in public.rglob("*"):
        if path.is_dir() and path.resolve() != path:
            raise ValueError(f"연결 디렉터리는 지원하지 않습니다: {path}")
        if not path.is_dir():
            files.add(checked_file(source, path))

    functions = source / "functions"
    existing = {checked_file(source, path) for path in functions.rglob("*") if not path.is_dir()}
    if existing != FUNCTIONS:
        raise ValueError(f"기존 Pages Functions 구성을 확인해 주세요: {sorted(str(p) for p in existing)}")
    private_files = set()
    for entry in FUNCTIONS:
        dependencies(source, entry, private_files)
    files.update(private_files)
    if WORKER in files:
        raise ValueError(f"기존 의존성과 이메일 Worker 경로가 겹칩니다: {WORKER}")

    route_file = Path("public/_routes.json")
    routes = json.loads((source / route_file).read_text(encoding="utf-8-sig"))
    includes, excludes = routes.get("include"), routes.get("exclude")
    if routes.get("version") != 1 or not all(isinstance(items, list) and
            all(isinstance(item, str) for item in items) for items in (includes, excludes)):
        raise ValueError("지원하는 형식의 Pages _routes.json이 필요합니다.")
    if any(fnmatch.fnmatchcase(ROUTE, item) for item in excludes) or ROUTE in includes:
        raise ValueError("기존 이메일 경로 설정이 발견되었습니다. 원본 배포를 확인해 주세요.")
    includes.append(ROUTE)
    if len(includes) + len(excludes) > 100:
        raise ValueError("Pages 경로 규칙 수가 100개를 초과합니다.")
    generated_routes = json.dumps(routes, ensure_ascii=False, indent=2) + "\n"
    worker_bytes = (PROJECT / WORKER).read_bytes()

    # Validate before creating anything. Open all outputs exclusively and never remove a directory.
    stage.mkdir(parents=True, exist_ok=True)
    for relative in sorted(files - {route_file}):
        target = stage / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        with (source / relative).open("rb") as reader, target.open("xb") as writer:
            shutil.copyfileobj(reader, writer)
    extras = {
        route_file: generated_routes.encode("utf-8"),
        WORKER: worker_bytes,
        Path("functions/email-request.js"): ADAPTER.encode("utf-8"),
    }
    for relative, data in extras.items():
        target = stage / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as output:
            output.write(data)
    print(f"준비 완료 · 기존 파일 {len(files) - 1}개 복사 · {stage}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="public과 functions가 있는 기존 Pages 사이트 폴더")
    parser.add_argument("stage", type=Path, help="비어 있거나 아직 생성되지 않은 스테이징 경로")
    args = parser.parse_args()
    try:
        prepare(args.source, args.stage)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"준비 중단 · {exc}\n")

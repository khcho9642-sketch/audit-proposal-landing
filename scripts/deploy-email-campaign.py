"""Merge only the email campaign files into the live Apps Script project."""

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


SOURCE = Path(__file__).resolve().parents[1] / "apps-script"
DESCRIPTION = "Audit proposal email campaign"
CAMPAIGN_FILES = ("EmailCampaign.gs", "CampaignMailer.gs", "CampaignEmail.html")


def clasp(directory, *arguments):
    executable = shutil.which("clasp.cmd") or shutil.which("clasp")
    if not executable:
        raise SystemExit("Install @google/clasp and sign in as the script owner.")
    return subprocess.check_output(
        [executable, *arguments], cwd=directory, text=True, encoding="utf-8"
    )


def merge_routes(remote, local):
    for method in ("Get", "Post"):
        route = next(line for line in local.splitlines()
                     if "return emailCampaign" + method + "_(e);" in line)
        signature = re.compile(r"^function do" + method + r"\((?:e)?\)\s*\{", re.M)
        matches = list(signature.finditer(remote))
        if len(matches) != 1:
            raise ValueError("Review the live do" + method + " handler before merging.")
        start = matches[0]
        if route.strip() in remote:
            if not remote[start.end():].lstrip().startswith(route.strip()):
                raise ValueError("Unexpected placement of the live email route.")
            continue
        old_route = ("if (e && e.parameter && e.parameter.action === 'emailRequest') "
                     + "return emailCampaign" + method + "_(e);")
        if old_route in remote:
            if not remote[start.end():].lstrip().startswith(old_route):
                raise ValueError("Unexpected placement of the previous email route.")
            remote = remote.replace(old_route, route.strip(), 1)
            continue
        remote = (remote[:start.start()] + "function do" + method + "(e) {\n"
                  + route + remote[start.end():])
    return remote


def pull(directory):
    shutil.copyfile(SOURCE / ".clasp.json", directory / ".clasp.json")
    clasp(directory, "pull")
    return {p.name: p.read_bytes() for p in directory.iterdir() if p.is_file()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--create", action="store_true", help="create a separate campaign deployment")
    group.add_argument("--update", metavar="CAMPAIGN_ID", help="update only the named campaign deployment")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="audit-email-") as first, tempfile.TemporaryDirectory() as second:
        stage = Path(first)
        baseline = pull(stage)
        deployments = clasp(stage, "list-deployments")
        campaign_ids = set(re.findall(
            r"^- (\S+) @\d+ - " + re.escape(DESCRIPTION) + r"\s*$", deployments, re.M))
        if args.create and campaign_ids:
            raise SystemExit("A campaign deployment already exists. Use --update with its ID.")
        if args.update and args.update not in campaign_ids:
            raise SystemExit("This ID does not identify an existing email campaign deployment.")
        manifest = json.loads((stage / "appsscript.json").read_text(encoding="utf-8"))
        if manifest.get("webapp") != {"executeAs": "USER_DEPLOYING", "access": "ANYONE_ANONYMOUS"}:
            raise SystemExit("Review live web app access settings before deploying.")
        live_code = stage / "Code.js"
        live_code.write_text(merge_routes(live_code.read_text(encoding="utf-8"),
                                          (SOURCE / "Code.js").read_text(encoding="utf-8")), encoding="utf-8")
        for name in CAMPAIGN_FILES:
            # clasp pulls Google SERVER_JS as .js, even when originally pushed as .gs.
            dest = Path(name).with_suffix(".js").name if name.endswith(".gs") else name
            shutil.copyfile(SOURCE / name, stage / dest)
        if not (args.create or args.update):
            print("Merge verified. Remote project files preserved:", ", ".join(sorted(baseline)))
            return
        if pull(Path(second)) != baseline:
            raise SystemExit("The live Apps Script changed while preparing the release. Retry.")
        print(clasp(stage, "push", "--force").strip())
        if args.create:
            print(clasp(stage, "deploy", "--description", DESCRIPTION).strip())
        else:
            print(clasp(stage, "deploy", "--deploymentId", args.update, "--description", DESCRIPTION).strip())


if __name__ == "__main__":
    main()

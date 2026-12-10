(() => {
  'use strict';
  const form = document.getElementById('inquiry-form');
  const fee = document.getElementById('desired-fee');
  const undecided = document.getElementById('fee-undecided');
  const button = document.getElementById('proposal-submit');
  const message = document.getElementById('form-message');
  let submitting = false;

  undecided.addEventListener('change', () => {
    if (undecided.checked) fee.value = '';
    fee.disabled = undecided.checked;
  });
  form.addEventListener('input', event => event.target.setCustomValidity?.(''));
  function showMessage(text, state) {
    message.textContent = text;
    message.dataset.state = state;
    message.classList.remove('hidden');
    message.focus({ preventScroll: true });
    message.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitting) return;
    for (const name of ['companyName', 'contactName', 'email', 'phone']) {
      const field = form.elements[name];
      field.value = field.value.trim();
      field.setCustomValidity(field.value ? '' : '필수 항목을 입력해 주세요.');
    }
    const phone = form.elements.phone;
    if (phone.value && (!/^[+()\d .-]{7,30}$/.test(phone.value) || phone.value.replace(/\D/g, '').length < 7)) {
      phone.setCustomValidity('연락 가능한 전화번호를 입력해 주세요.');
    }
    if (!form.reportValidity()) return;
    const payload = Object.fromEntries(new FormData(form).entries());
    payload.auditFee = undecided.checked ? '' : fee.value;
    payload.feeUndecided = undecided.checked;
    submitting = true;
    button.disabled = true;
    button.textContent = '신청 내용 전송 중…';
    form.setAttribute('aria-busy', 'true');
    message.classList.add('hidden');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);
    try {
      const response = await fetch('/api/proposal-inquiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const receipt = await response.json();
      if (!response.ok || receipt.success !== true) throw new Error('UNCONFIRMED');
      form.reset();
      fee.disabled = false;
      showMessage('신청이 접수되었습니다. 입력하신 이메일로 수신 확인 메일을 보내드립니다. 회사 현황을 검토한 뒤 연락드리겠습니다.', 'success');
    } catch (_) {
      showMessage('접수 여부를 확인하지 못했습니다. 입력 내용은 유지됩니다. 중복 신청 전에 수신 확인 이메일을 확인하거나 010-8930-9642로 문의해 주세요.', 'error');
    } finally {
      clearTimeout(timeout);
      submitting = false;
      button.disabled = false;
      button.textContent = '무료 맞춤 제안서 신청';
      form.removeAttribute('aria-busy');
    }
  });

  const mobileCta = document.getElementById('mobile-sticky-inquiry-cta');
  if (mobileCta && typeof IntersectionObserver !== 'undefined') {
    const hero = document.getElementById('top');
    const inquiry = document.getElementById('inquiry');
    const footer = document.querySelector('footer');
    let heroVisible = true;
    let conversionZoneVisible = false;
    const updateMobileCta = () => {
      mobileCta.classList.toggle('is-visible', !heroVisible && !conversionZoneVisible);
    };
    const heroObserver = new IntersectionObserver(entries => {
      heroVisible = entries[0].isIntersecting;
      updateMobileCta();
    }, { threshold: 0.08 });
    const conversionObserver = new IntersectionObserver(entries => {
      conversionZoneVisible = entries.some(entry => entry.isIntersecting);
      updateMobileCta();
    }, { threshold: 0.02 });
    heroObserver.observe(hero);
    conversionObserver.observe(inquiry);
    conversionObserver.observe(footer);
  }
})();

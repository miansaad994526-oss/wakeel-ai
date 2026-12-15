// Pay-as-you-go purchase, and the return from the Safepay checkout page.
// The server decides the price and confirms payment; this file only starts and reports.
(function () {
  const TRACKER_KEY = 'pleader_pending_tracker';

  async function buyPack(packId) {
    if (typeof currentUser === 'undefined' || !currentUser || !currentUser.id) { showAuth('register'); return; }
    try {
      const headers = await authHeaders();
      const res = await fetch('/api/payments', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'create', pack: packId, origin: window.location.origin })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not start payment. Please try again.');
      try { sessionStorage.setItem(TRACKER_KEY, data.tracker); } catch (e) { /* private window: nothing to remember */ }
      window.location.href = data.checkout_url;
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  async function waitForSession() {
    for (let i = 0; i < 10; i++) {
      try { return await authHeaders(); } catch (e) { await new Promise(r => setTimeout(r, 1000)); }
    }
    throw new Error('Please sign in to confirm your payment.');
  }

  async function finishPayment() {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get('payment');
    if (outcome !== 'return' && outcome !== 'cancelled') return;
    history.replaceState(null, '', '/');
    if (outcome === 'cancelled') { showToast('Payment cancelled. Nothing was charged.'); return; }

    let tracker = params.get('tracker');
    try { tracker = tracker || sessionStorage.getItem(TRACKER_KEY); } catch (e) { /* ignore */ }
    if (!tracker) { showToast('We could not find that payment. Check Plan & Usage.', 'err'); return; }

    try {
      const headers = await waitForSession();
      const res = await fetch('/api/payments', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'confirm', tracker })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not confirm payment.');
      if (data.status === 'paid') {
        try { sessionStorage.removeItem(TRACKER_KEY); } catch (e) { /* ignore */ }
        showToast('Payment received. 10 documents have been added to your account.');
      } else {
        showToast('Payment is still being confirmed. Refresh in a minute.');
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  // Weekly, Monthly or Ultra: starts a Safepay subscription. The plan changes only when Safepay's webhook confirms payment.
  async function buySubscription(plan) {
    if (typeof currentUser === 'undefined' || !currentUser || !currentUser.id) { showAuth('register'); return; }
    try {
      const headers = await authHeaders();
      const res = await fetch('/api/subscriptions', {
        method: 'POST',
        headers,
        body: JSON.stringify({ plan, origin: window.location.origin })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not start the subscription. Please try again.');
      window.location.href = data.checkout_url;
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  window.buySubscription = buySubscription;
  window.buyPack = buyPack;
  setTimeout(finishPayment, 1500);
})();

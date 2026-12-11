// Winch commands and status live in HA. This launcher performs no cloud polling.
(() => {
  'use strict';
  const url = 'http://homeassistant.tail27954d.ts.net/local/sungam-winch.html';
  const panel = document.getElementById('winch-panel');
  if (panel) panel.innerHTML = `<div class="flex flex-wrap items-center justify-between gap-3"><div><h2 class="font-bold text-lg">윈치 제어</h2><p class="text-sm text-gray-600 mt-1">올림·내림과 자동 운전 설정은 Tailscale 연결과 HA 관리자 로그인이 필요합니다.</p></div><a href="${url}" referrerpolicy="no-referrer" class="bg-blue-700 text-white px-5 py-3 rounded-xl font-bold">로그인 후 윈치 제어</a></div>`;
  window.FarmWinch = {
    cardHtml(id) {
      return /^[1-7]$/.test(String(id)) ? `<a href="${url}?batch=${id}" onclick="event.stopPropagation()" referrerpolicy="no-referrer" class="block text-center rounded-lg bg-blue-50 text-blue-700 py-2 mt-3 font-bold text-sm">윈치 제어 · HA</a>` : '';
    },
    render() {
      document.querySelectorAll('[data-winch-warning]').forEach(node => { node.hidden = true; });
    },
    getSignalHistory(id) { return window.FarmWinchHistory?.getSignalHistory(id) ?? null; }
  };
  document.dispatchEvent(new Event('winch-ready'));
})();

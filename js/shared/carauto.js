/* =========================================
   차에 타면 자동 길안내 — 안드로이드 앱 공통 화면 부품 (JM 플래너 5개가 같은 파일을 씀 · 12-08)
   - 폰(네이티브)이 차량 블루투스·Android Auto 연결을 직접 알아챔 → 단축어·루틴 필요 없음
   - 첫 자가용 일정이 생기면(직접 저장·비서가 넣어 줌 모두) 묻지 않고 켬, 끄고 켜기는 홈의 얇은 스위치 줄
   - 일정이 있는 플래너 앱끼리 출발 시각을 주고받아, 가장 빠른 일정 하나만 알림 (네이티브 CarNav)
   앱마다 CarAuto.setup({...})으로 연결:
     bridge(): 네이티브 다리 (setCar(json) · carStatus() · requestCarPermission() · requestNotifyPermission() · openCarSettings(which))
               WebView 다리는 글자를 돌려주고, 캐패시터 플러그인은 Promise를 돌려줌 → 둘 다 받음
     legs(now): 앞으로 갈 자가용 구간 [{ id, dep, until, due, title, place, home, trip, tmap, kakao, web }] (ms 시각)
     pref() / setPref(v): 내비 'tmap' | 'kakaomap' | 'choice'
     toast(msg), key: localStorage 앞글자, name: 앱 이름
     goLabel: (선택) 내비 대신 앱이 직접 길안내를 열 때 버튼 글자 — 그때 legs의 tmap에 앱 주소(예: roadplanner://next)
   ========================================= */
(function (root) {
  const CarAuto = {
    cfg: null,
    setup(cfg) {
      this.cfg = Object.assign({ key: 'jm', name: '플래너', toast: m => { try { alert(m); } catch (e) { } } }, cfg || {});
      this._css();
      // 앱을 다시 볼 때(설정 화면에서 돌아옴 등) 상태·구간을 다시 맞춤
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        this.refreshRow();
        if (document.getElementById('ca-sheet')) this.sheet(false);
        this.push();
      });
      setTimeout(() => this.push(), 1500);
    },
    _b() { try { return this.cfg && this.cfg.bridge && this.cfg.bridge(); } catch (e) { return null; } },
    isAndroidApp() { const b = this._b(); return !!(b && b.setCar && /Android/i.test(navigator.userAgent || '')); },
    _k(n) { return `${this.cfg.key}_car_${n}`; },
    /** 켜짐 여부: 'on' | 'off' | null(아직 정한 적 없음) */
    _state() { try { return localStorage.getItem(this._k('auto')); } catch (e) { return null; } },
    on() { return this._state() === 'on'; },
    _set(on) { try { localStorage.setItem(this._k('auto'), on ? 'on' : 'off'); } catch (e) { } },

    /** 폰에 넘길 설정 (일정이 바뀔 때·앱을 열 때마다 앱이 불러 줌) */
    payload(now = new Date()) {
      const p = this.cfg.pref ? this.cfg.pref() : 'choice';
      let drives = [];
      if (this.on()) { try { drives = (this.cfg.legs(now) || []).filter(l => l && l.dep && l.until > now.getTime()).sort((a, b) => a.dep - b.dep).slice(0, 40); } catch (e) { drives = []; } }
      drives.forEach(l => { if (!l.ask) l.ask = `${l.place}${this.ro(l.place)} 출발할까요?`; });
      return { on: this.on(), pref: p === 'tmap' || p === 'kakaomap' ? p : 'choice', goLabel: this.cfg.goLabel || '', drives };
    },
    push() {
      if (!this.isAndroidApp()) return;
      // 아직 정한 적 없는데 자가용 일정이 생겼으면 (비서·가족이 넣어 준 일정 포함) 묻지 않고 켬
      if (this._state() === null) {
        let has = false;
        try { has = (this.cfg.legs(new Date()) || []).length > 0; } catch (e) { }
        if (has) { this._set(true); setTimeout(() => this.sheet(true), 900); }
      }
      try { this._b().setCar(JSON.stringify(this.payload())); } catch (e) { }
    },

    /** 일정 저장 직후 앱이 부름: 처음 저장하는 자가용 일정이면 켜고 권한 안내 (묻지 않음) */
    firstOn(isCar) {
      if (!this.isAndroidApp() || !isCar || this._state() !== null) { this.push(); return false; }
      this._set(true);
      this.push();
      setTimeout(() => this.sheet(true), 900);
      return true;
    },
    toggle(el) {
      const on = !this.on();
      this._set(on);
      if (el) { el.classList.toggle('on', on); el.setAttribute('aria-checked', String(on)); }
      this.push();
      this.refreshRow();
      if (on) this.sheet(true); else this.cfg.toast('차에 타면 자동 길안내를 껐어요');
    },
    /** 스위치를 옆으로 밀기: 오른쪽 = 켬, 왼쪽 = 끔 (짧게 누르면 onclick) */
    _ts(e) { this._sx = e.touches && e.touches[0] ? e.touches[0].clientX : null; },
    _te(e, el) {
      const t = e.changedTouches && e.changedTouches[0];
      if (!t || this._sx == null) return;
      const dx = t.clientX - this._sx; this._sx = null;
      if (Math.abs(dx) < 12) return;
      e.preventDefault();
      if ((dx > 0) !== this.on()) this.toggle(el);
    },

    async status() {
      const b = this._b();
      try {
        const r = b && b.carStatus ? await Promise.resolve(b.carStatus()) : null;
        return typeof r === 'string' ? JSON.parse(r) : (r || null);
      } catch (e) { return null; }
    },
    /** WebView 다리는 권한 창이 끝나면 window.CarAuto._permDone()을 부름 */
    _ask(fn) {
      const b = this._b();
      if (!b || !b[fn]) return Promise.resolve();
      return new Promise(res => {
        let done = false;
        const fin = () => { if (!done) { done = true; this._permDone = null; res(); } };
        this._permDone = fin;
        try { const r = b[fn](); if (r && r.then) r.then(fin, fin); } catch (e) { fin(); }
        setTimeout(fin, 30000);
      });
    },

    /** 홈 얇은 줄 (안드로이드 앱만) */
    rowHtml() {
      if (!this.isAndroidApp()) return '';
      const on = this.on();
      setTimeout(() => this.refreshRow(), 0);
      return `<div class="ca-row" id="caRow">
        <button type="button" class="ca-go" onclick="CarAuto.sheet(false)">
          <span class="ca-ic" aria-hidden="true">🚗</span>
          <span class="ca-t"><b>차에 타면 자동 길안내</b><small id="caRowSub">${on ? '켜짐 · 차에 연결되면 오늘 일정 내비' : '꺼짐'}</small></span>
        </button>
        <button type="button" class="ca-sw ${on ? 'on' : ''}" role="switch" aria-checked="${on}" aria-label="차에 타면 자동 길안내"
          onclick="CarAuto.toggle(this)" ontouchstart="CarAuto._ts(event)" ontouchend="CarAuto._te(event,this)"><i></i></button>
      </div>`;
    },
    async refreshRow() {
      const el = document.getElementById('caRowSub');
      if (!el) return;
      const sw = document.querySelector('#caRow .ca-sw');
      if (sw) { sw.classList.toggle('on', this.on()); sw.setAttribute('aria-checked', String(this.on())); }
      if (!this.on()) { el.textContent = '꺼짐'; el.classList.remove('warn'); return; }
      const st = await this.status();
      const miss = st && (!st.bt || !st.notifications);
      el.textContent = miss ? '⚠ 권한을 허용해야 동작해요 · 눌러서 확인' : '켜짐 · 차에 연결되면 오늘 일정 내비';
      el.classList.toggle('warn', !!miss);
    },

    /** 권한 안내 창. auto=true면 알림 → 근처 기기 권한 창을 차례로 바로 띄움 */
    async sheet(auto) {
      if (!this.isAndroidApp()) return;
      if (auto) {
        let st = await this.status() || {};
        if (!st.notifications) { await this._ask('requestNotifyPermission'); st = await this.status() || {}; }
        if (!st.bt) await this._ask('requestCarPermission');
      }
      const st = await this.status() || {};
      const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const row = (ok, label, sub, btn, what) => `<div class="ca-perm"><span class="${ok ? 'ok' : 'no'}">${ok ? '✓' : '!'}</span>
        <span class="ca-perm-t"><b>${label}</b><small>${sub}</small></span>${ok ? '' : `<button type="button" class="ca-btn" onclick="CarAuto.fix('${what}')">${btn}</button>`}</div>`;
      const pref = this.cfg.pref ? this.cfg.pref() : 'choice';
      const opt = (v, label) => `<button type="button" class="${pref === v ? 'on' : ''}" onclick="CarAuto.setPref('${v}')">${label}</button>`;
      const html = `<div class="ca-box" role="dialog" aria-label="차에 타면 자동 길안내">
        <div class="ca-head"><b>🚗 차에 타면 자동 길안내</b>
          <button type="button" class="ca-sw ${this.on() ? 'on' : ''}" role="switch" aria-checked="${this.on()}" aria-label="켜기" onclick="CarAuto.toggle(this)" ontouchstart="CarAuto._ts(event)" ontouchend="CarAuto._te(event,this)"><i></i></button></div>
        <p>어느 차든 블루투스나 Android Auto로 연결되면, ${esc(this.cfg.name)}에 일정이 있을 때 바로 길안내를 띄워요. 일정이 없으면 아무것도 안 떠요. 다른 JM 플래너 앱에도 일정이 있으면 출발이 가장 빠른 일정 하나만 알려 드려요.</p>
        ${row(st.notifications, '알림', '차에 타면 알림으로 알려 드려요', '허용', 'noti')}
        ${row(st.bt, '근처 기기', '연결된 기기가 차인지 알아봐요', '허용', 'bt')}
        ${row(st.fullScreen !== false, '화면 꺼져 있을 때 전체 화면', '폰을 보지 않아도 바로 보이게', '설정', 'fullscreen')}
        ${row(st.battery, '배터리 사용 제한 없음 (권장)', '오래 안 열어도 차 연결을 놓치지 않게', '설정', 'battery')}
        <div class="ca-lbl">자가용 내비</div>
        <div class="ca-seg">${opt('tmap', '티맵')}${opt('kakaomap', '카카오맵')}${opt('choice', '매번 선택')}</div>
        <button type="button" class="ca-ok" onclick="CarAuto.close()">확인</button>
      </div>`;
      let bg = document.getElementById('ca-sheet');
      if (!bg) {
        bg = document.createElement('div');
        bg.id = 'ca-sheet';
        bg.onclick = e => { if (e.target === bg) this.close(); };
        document.body.appendChild(bg);
      }
      bg.innerHTML = html;
      this.refreshRow();
    },
    close() { const bg = document.getElementById('ca-sheet'); if (bg) bg.remove(); this.refreshRow(); },
    setPref(v) { if (this.cfg.setPref) this.cfg.setPref(v); this.push(); this.sheet(false); },
    async fix(what) {
      const b = this._b();
      if (what === 'noti') {
        await this._ask('requestNotifyPermission');
        const st = await this.status();
        if (st && !st.notifications && b && b.openCarSettings) b.openCarSettings('notifications');
      } else if (what === 'bt') {
        await this._ask('requestCarPermission');
        const st = await this.status();
        if (st && !st.bt) { this.cfg.toast('설정 > 애플리케이션 > 권한에서 근처 기기를 허용해 주세요'); if (b && b.openCarSettings) b.openCarSettings('app'); }
      } else if (b && b.openCarSettings) b.openCarSettings(what);
      this.sheet(false);
    },

    /** 받침에 따라 로/으로 (CC·영문·숫자 포함) */
    ro(w) {
      const ch = String(w || '').replace(/[\s)\]}'"·.]+$/, '').slice(-1), c = ch.charCodeAt(0);
      if (/[0-9]/.test(ch)) return '036'.includes(ch) ? '으로' : '로';
      if (/[a-z]/i.test(ch)) return /[mn]/i.test(ch) ? '으로' : '로';
      if (!(c >= 0xAC00 && c <= 0xD7A3)) return '(으)로';
      const j = (c - 0xAC00) % 28;
      return j === 0 || j === 8 ? '로' : '으로';
    },
    /** 장소 이름만 있을 때 내비 주소 (출발지 없음 → 지금 위치에서) */
    urlsByName(place) {
      const q = encodeURIComponent(place || '');
      return { tmap: `tmap://search?name=${q}`, kakao: `kakaomap://search?q=${q}`, web: `https://map.kakao.com/link/search/${q}` };
    },

    _css() {
      if (document.getElementById('ca-css')) return;
      const st = document.createElement('style');
      st.id = 'ca-css';
      st.textContent = `
.ca-row{display:flex;align-items:center;background:#191F28;border-radius:14px;margin:0 0 12px;color:#fff}
.ca-go{flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding:7px 4px 7px 10px;background:transparent;border:0;color:inherit;text-align:left;font:inherit;cursor:pointer}
.ca-ic{flex:none;width:28px;height:28px;border-radius:8px;display:grid;place-items:center;background:#3182F6;font-size:15px}
.ca-t{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.ca-t b{font-size:14px;font-weight:700;letter-spacing:-.3px}
.ca-t small{font-size:12px;color:#C9CFD8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ca-t small.warn{color:#FFB86B}
.ca-sw{flex:none;position:relative;width:50px;height:30px;margin:0 12px 0 6px;border-radius:15px;border:0;background:#4E5968;cursor:pointer;transition:background .2s;padding:0}
.ca-sw i{position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:#fff;transition:transform .2s}
.ca-sw.on{background:#3182F6}.ca-sw.on i{transform:translateX(20px)}
#ca-sheet{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center}
.ca-box{width:100%;max-width:520px;max-height:90vh;overflow:auto;background:#fff;color:#191F28;border-radius:20px 20px 0 0;padding:18px 18px calc(18px + env(safe-area-inset-bottom));font-size:15px;line-height:1.5;box-sizing:border-box}
.ca-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.ca-head b{font-size:18px}
.ca-head .ca-sw{margin:0}
.ca-box p{margin:10px 0 6px;color:#4E5968;font-size:14px}
.ca-perm{display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid #EEF0F3}
.ca-perm>span:first-child{flex:none;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font-weight:800;font-size:13px}
.ca-perm .ok{background:#E7F4EC;color:#1F7A4C}.ca-perm .no{background:#FDF1E3;color:#C2410C}
.ca-perm-t{flex:1;min-width:0;display:flex;flex-direction:column}.ca-perm-t small{color:#6B7684;font-size:12.5px}
.ca-btn{flex:none;height:36px;padding:0 14px;border-radius:10px;border:1px solid #D5D8DF;background:#fff;font:inherit;font-size:14px;font-weight:700;color:#191F28}
.ca-lbl{margin:12px 0 6px;font-size:13px;color:#6B7684;font-weight:700}
.ca-seg{display:flex;gap:6px}.ca-seg button{flex:1;height:40px;border-radius:10px;border:0;background:#F2F4F6;font:inherit;font-size:14px;color:#4E5968}
.ca-seg button.on{background:#191F28;color:#fff;font-weight:700}
.ca-ok{width:100%;height:50px;margin-top:16px;border-radius:12px;border:0;background:#191F28;color:#fff;font:inherit;font-size:16px;font-weight:700}`;
      document.head.appendChild(st);
    }
  };
  root.CarAuto = CarAuto;
  if (typeof module !== 'undefined') module.exports = CarAuto;
})(typeof window !== 'undefined' ? window : globalThis);

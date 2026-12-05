/* =========================================
   CEO플래너 — 장소 검색 · 이동 시간 자동 계산 (12/05 실사용 점검 A)
   로드플래너와 같은 서버 함수(manager-planner-route)를 씀. 카카오 · 티맵 키는 서버에만 있어요.
   - search(q): 카카오 장소 검색 → [{ name, addr, x, y }]
   - driveMin(from, to, arriveAt): 그 시각에 도착하는 기준 티맵 교통 예측(분) → 안 되면 지금 교통 → 안 되면 null
   - 고른 장소 좌표는 이 기기에 기억(이름으로 찾음). 서버 저장 내용은 바뀌지 않아요.
   ========================================= */
const RouteAPI = {
  URL: 'https://iaccdqcthhtvvetmbryr.supabase.co/functions/v1/manager-planner-route',
  // 버디플래너 프로젝트 공개(anon) 키 — 로드플래너 js/api.js 와 같음 (함수 호출 권한 확인용, 공개돼도 되는 키)
  ANON: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImlhY2NkcWN0aGh0dnZldG1icnlyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM0MzM1MDksImV4cCI6MjEwOTAwOTUwOX0.WUuGsdr-mG0gEqhEFQTS0ew8Kr6uy9l7PZ6pXe5zbRM',
  KEY: 'ceop_places',
  HOME: '자택',

  async call(service, params = {}, timeoutMs = 8000) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(this.URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.ANON, apikey: this.ANON },
        body: JSON.stringify({ service, ...params }),
        signal: ctrl ? ctrl.signal : undefined,
      });
      return res.ok ? await res.json() : null;
    } catch (e) { return null; } finally { if (timer) clearTimeout(timer); }
  },

  /** 카카오 장소 검색 — 실패하면 null (0건과 구분) */
  async search(q) {
    q = String(q || '').trim();
    if (q.length < 2) return [];
    const d = await this.call('kakao_keyword', { query: q });
    if (!d || !Array.isArray(d.documents)) return null;
    return d.documents.slice(0, 6).map(x => ({ name: x.place_name, addr: x.road_address_name || x.address_name || '', x: +x.x, y: +x.y }))
      .filter(p => p.name && isFinite(p.x) && isFinite(p.y));
  },

  // ---- 이 기기에 기억한 장소 (이름 → 좌표) ----
  _k(name) { return String(name || '').replace(/\s+/g, '').toLowerCase(); },
  _all() { try { return JSON.parse(localStorage.getItem(this.KEY) || '{}') || {}; } catch (e) { return {}; } },
  remember(name, p) {
    if (!name || !p || !isFinite(p.x) || !isFinite(p.y)) return;
    const all = this._all(); all[this._k(name)] = { name: p.name || name, addr: p.addr || '', x: p.x, y: p.y };
    try { localStorage.setItem(this.KEY, JSON.stringify(all)); } catch (e) { /* 저장 공간 부족 */ }
  },
  known(name) { return name ? this._all()[this._k(name)] || null : null; },

  /** 이름으로 좌표 — 기억한 게 없으면 검색 첫 결과 (그것도 기억) */
  async locate(name) {
    if (!name) return null;
    const k = this.known(name);
    if (k) return k;
    const r = await this.search(name);
    if (r && r[0]) { this.remember(name, r[0]); return r[0]; }
    return null;
  },

  /** 차로 가는 시간(분). arriveAt: Date (그 시각 도착 기준 예측) */
  async driveMin(from, to, arriveAt) {
    if (!from || !to) return null;
    if (Math.abs(from.x - to.x) < 1e-4 && Math.abs(from.y - to.y) < 1e-4) return { min: 0, basis: 'same' };
    const c = { sx: from.x, sy: from.y, ex: to.x, ey: to.y };
    const pad = n => String(n).padStart(2, '0');
    const now = Date.now();
    if (arriveAt && arriveAt.getTime() > now + 10 * 60000) {
      const at = `${arriveAt.getFullYear()}-${pad(arriveAt.getMonth() + 1)}-${pad(arriveAt.getDate())}T${pad(arriveAt.getHours())}:${pad(arriveAt.getMinutes())}`;
      const d = await this.call('tmap_route_at', { ...c, at, mode: 'arrive' }, 10000);
      const f = d && Array.isArray(d.features) && d.features[0];
      const sec = f && f.properties && Number(f.properties.totalTime);
      if (sec > 0) return { min: Math.ceil(sec / 60), basis: 'predict' };
    }
    const d2 = await this.call('kakao_directions', c);
    const r = d2 && Array.isArray(d2.routes) && d2.routes[0];
    if (r && r.result_code === 0 && r.summary) return { min: Math.ceil(r.summary.duration / 60), basis: 'now' };
    return null;
  },
};

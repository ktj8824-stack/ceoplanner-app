/* =========================================
   CEO플래너 — 데이터 저장소 (비서 웹 · CEO 앱 공용)
   - 데모 모드: 이 브라우저 localStorage 에 저장.
     같은 브라우저의 다른 탭(비서 웹 ↔ CEO 앱)에도 바로 반영됩니다.
   - Supabase 모드: config.js 에 주소·키가 있으면 서버에 저장하고 실시간 동기화.
   화면 코드는 모드와 상관없이 Store.* 만 사용합니다.
   ========================================= */
const Store = {
  KEY: 'CEOP_DATA_V1',
  role: 'ceo',          // 'ceo' | 'secretary' | 'driver'
  mode: 'demo',         // 'demo' | 'supabase'
  data: null,
  client: null,
  user: null,
  ceoId: null,
  companyId: null,
  needsLogin: false,
  loginError: null,
  _subs: [],

  async init(role) {
    this.role = role;
    const cfg = window.CEOP_CONFIG || {};
    let forced = false; try { forced = localStorage.getItem('CEOP_DEMO') === '1'; } catch { /* 저장소 막힘 */ }
    this.forcedDemo = forced;
    // 서버 주소가 있는데 연결 프로그램을 못 받았으면(인터넷이 약함) 데모로 빠지지 말고 멈춰서 알려요
    // (그대로 두면 '김대표님' 데모 일정이 진짜처럼 보여요)
    if (!forced && cfg.SUPABASE_URL && cfg.SUPABASE_KEY && !window.supabase) {
      const err = new Error('인터넷 연결이 약해서 서버에 연결하지 못했어요. 연결을 확인하고 다시 열어 주세요.'); err.offline = true; throw err;
    }
    if (!forced && cfg.SUPABASE_URL && cfg.SUPABASE_KEY && window.supabase) {
      this.mode = 'supabase';
      this.client = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
      const { data } = await this.client.auth.getSession();
      if (!data.session) { this.needsLogin = true; this.data = this._empty(); return; }
      try { await this._afterLogin(data.session.user); }
      catch (err) { await this.client.auth.signOut(); this.loginError = err.message; this.needsLogin = true; this.data = this._empty(); }
    } else {
      this.mode = 'demo';
      this._loadDemo();
      window.addEventListener('storage', e => { if (e.key === this.KEY) { this._loadDemo(); this._emit(); } });
    }
  },

  _empty() { return { profile: {}, schedules: [], messages: [], members: [], company: null, payments: [] }; },

  // ───────── 구독 (데이터가 바뀌면 화면 다시 그리기) ─────────
  on(fn) { this._subs.push(fn); },
  _emit() { this._subs.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); },

  // ───────── 읽기 ─────────
  profile() { return this.data.profile || {}; },
  /** 비서에게는 CEO 개인 일정을 '바쁨'으로 가려서 돌려줍니다. */
  _view(s) {
    if (this.role === 'secretary' && s.visibility === 'private') {
      return { id: s.id, date: s.date, start: s.start, end: s.end, title: '바쁨', category: 'personal', mode: 'none', visibility: 'private', masked: true, briefing: {} };
    }
    return s;
  },
  list() { return this.data.schedules.map(s => this._view(s)); },
  byDate(ymd) { return this.list().filter(s => s.date === ymd).sort((a, b) => a.start.localeCompare(b.start)); },
  get(id) { const s = this.data.schedules.find(x => x.id === id); return s ? this._view(s) : null; },
  messages() { return [...this.data.messages].sort((a, b) => a.at.localeCompare(b.at)); },
  /** 회사 구독 정보 { plan, trialUntil, paidUntil, extraExecs } · 결제 내역 */
  company() {
    if (!this.data.company && this.mode === 'demo') { this.data.company = Demo.company(); this._persistDemo(); }   // 한 번 정하면 저장 (열 때마다 다시 계산 X)
    return this.data.company;
  },
  payments() { return this.data.payments || []; },
  /** 공지사항 (새 글 먼저, 고정 글은 맨 위) */
  notices() {
    if (!this.data.notices && this.mode === 'demo') { this.data.notices = Demo.notices(); this._persistDemo(); }
    const list = this.data.notices || [];
    return [...list].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.at.localeCompare(a.at));
  },
  /** 데모 전용: 회사 구독 정보 바꾸기 */
  demoSetCompany(patch) { this.data.company = { ...this.company(), ...patch }; this._saveDemo(); },

  /** 결제: action 'pay_quote' | 'pay_prepare' | 'pay_confirm' | 'pay_schedule'. 데모에서는 서버 없이 바로 반영 (계산은 Plan.quote — 서버와 같은 규칙) */
  async billing(action, payload = {}) {
    if (this.mode === 'supabase') {
      const r = await this._account({ action, ...payload });
      if (action === 'pay_confirm' || action === 'pay_schedule') { await this._reload(); this._emit(); }
      return r;
    }
    const execs = Number(payload.extraExecs || 0);
    const c = this.company(), now = new Date();
    if (action === 'pay_quote' || action === 'pay_prepare') {
      if (!['basic', 'premium'].includes(payload.plan)) throw new Error('요금제를 다시 골라 주세요.');
      const q = Plan.quote(c, payload.plan, execs, now);
      if (action === 'pay_quote') return q;
      if (q.kind === 'reduce') throw new Error('줄일 때는 결제하지 않아요. "다음 결제일부터 바꾸기"를 눌러 주세요.');
      const k = new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
      const orderId = `CEO-${k}-DEMO${String(Date.now()).slice(-2)}`;
      this._demoOrders = { ...(this._demoOrders || {}), [orderId]: q };
      return { orderId, ...q, mode: 'demo' };
    }
    if (action === 'pay_schedule') {
      const q = Plan.quote(c, payload.plan, execs, now);
      const same = c.plan === payload.plan && (c.extraExecs || 0) === execs;
      if (q.kind !== 'reduce' && !same) throw new Error('늘릴 때는 결제가 필요해요.');
      this.data.company = { ...c, nextPlan: same ? null : payload.plan, nextExtraExecs: same ? null : execs };
      this._saveDemo(); this._emit();
      return { nextPlan: this.data.company.nextPlan, nextExtraExecs: this.data.company.nextExtraExecs, nextBillAt: c.paidUntil, monthly: q.monthly };
    }
    if (action === 'pay_confirm') {
      const q = (this._demoOrders || {})[payload.orderId] || Plan.quote(c, payload.plan, execs, now);
      let end;
      if (q.kind === 'prorate') end = new Date(c.paidUntil);
      else { const start = c.paidUntil && new Date(c.paidUntil) > now ? new Date(c.paidUntil) : now; end = new Date(start); end.setMonth(end.getMonth() + 1); }
      this.data.company = { ...c, plan: q.plan, extraExecs: q.extraExecs, paidUntil: end.toISOString(), nextPlan: null, nextExtraExecs: null };
      this.data.payments = [{ orderId: payload.orderId, kind: q.kind, plan: q.plan, extraExecs: q.extraExecs, amount: q.amount, vat: q.vat, status: 'DONE', method: '데모 결제', approvedAt: now.toISOString(), periodEnd: end.toISOString(), mode: 'demo' }, ...this.payments()].slice(0, 12);
      this._saveDemo();
      return { status: 'DONE', orderId: payload.orderId, kind: q.kind, plan: q.plan, extraExecs: q.extraExecs, amount: q.amount, vat: q.vat, method: '데모 결제', periodEnd: end.toISOString(), mode: 'demo' };
    }
    throw new Error('알 수 없는 결제 요청이에요.');
  },

  /** 우리 회사 계정 목록 (대표 · 비서 화면의 '계정 관리') */
  members() {
    const order = { ceo: 0, secretary: 1, driver: 2 };
    const list = this.data.members || Demo.members(this.data.profile);
    return [...list].sort((a, b) => order[a.role] - order[b.role] || a.name.localeCompare(b.name));
  },

  // ───────── 쓰기 ─────────
  async upsert(s) {
    if (!s.id) s.id = U.uid();
    if (!s.createdBy) s.createdBy = this.role;
    this._stampCreated(s);
    // 비서가 수정하면 CEO 확인을 다시 받음
    if (this.role === 'secretary') s.ackAt = null;
    if (this.mode === 'supabase') {
      const { error } = await this.client.from('ceo_schedules').upsert(this._toRow(s));
      if (error) throw error;
      await this._reload();
    } else {
      const i = this.data.schedules.findIndex(x => x.id === s.id);
      if (i >= 0) this.data.schedules[i] = { ...this.data.schedules[i], ...s }; else this.data.schedules.push(s);
      this._saveDemo();
    }
    return s;
  },

  /** 처음 만든 시각 (대표 앱 '비서가 방금 추가 · 13:10'). 서버는 created_at 기본값이 넣고, 데모는 여기서 찍어요.
   *  이미 있는 일정을 고칠 때는 그대로 둬요 */
  _stampCreated(s) {
    if (s.createdAt) return;
    const old = this.data.schedules.find(x => x.id === s.id);
    if (old) { if (old.createdAt) s.createdAt = old.createdAt; return; }
    s.createdAt = new Date().toISOString();
  },

  async remove(id) {
    if (this.mode === 'supabase') {
      const { error } = await this.client.from('ceo_schedules').delete().eq('id', id);
      if (error) throw error;
      await this._reload();
    } else {
      this.data.schedules = this.data.schedules.filter(s => s.id !== id);
      this._saveDemo();
    }
  },

  /** 여러 일정을 한 번에 저장 (반복 일정 등록 · 이후 반복 일정 함께 바꾸기) */
  async upsertMany(list) {
    if (!list.length) return [];
    for (const s of list) { if (!s.id) s.id = U.uid(); if (!s.createdBy) s.createdBy = this.role; this._stampCreated(s); if (this.role === 'secretary') s.ackAt = null; }
    if (this.mode === 'supabase') {
      const { error } = await this.client.from('ceo_schedules').upsert(list.map(s => this._toRow(s)));
      if (error) throw error;
      await this._reload();
    } else {
      for (const s of list) {
        const i = this.data.schedules.findIndex(x => x.id === s.id);
        if (i >= 0) this.data.schedules[i] = { ...this.data.schedules[i], ...s }; else this.data.schedules.push(s);
      }
      this._saveDemo();
    }
    return list;
  },

  async removeMany(ids) {
    if (!ids.length) return;
    if (this.mode === 'supabase') {
      const { error } = await this.client.from('ceo_schedules').delete().in('id', ids);
      if (error) throw error;
      await this._reload();
    } else {
      this.data.schedules = this.data.schedules.filter(s => !ids.includes(s.id));
      this._saveDemo();
    }
  },

  /** 실제 기록 더하기 — { departAt, arriveAt, rating } (대표 앱에서. 확인 상태는 그대로) */
  async setActual(id, fields) {
    const s = this.data.schedules.find(x => x.id === id); if (!s) return;
    const actual = { ...(s.actual || {}), ...fields };
    if (this.mode === 'supabase') {
      const { error } = await this.client.from('ceo_schedules').update({ actual }).eq('id', id);
      if (error) throw error;
      await this._reload();
    } else { s.actual = actual; if (fields.invited) s.invitedAt = this._invitedAt(actual); this._saveDemo(); }
  },
  /** 손님 초대장을 보낸 시각 (actual.invited.at → ISO) — 일정의 s.invitedAt */
  _invitedAt(actual) { const at = actual && actual.invited && actual.invited.at; return at ? new Date(at).toISOString() : null; },

  /** 대표가 여러 일정을 한 번에 확인 (브리핑 '모두 확인') */
  async ackMany(ids) {
    if (!ids.length) return;
    const at = new Date().toISOString();
    if (this.mode === 'supabase') {
      const { error } = await this.client.from('ceo_schedules').update({ ack_at: at }).in('id', ids);
      if (error) throw error;
      await this._reload();
    } else {
      this.data.schedules.forEach(s => { if (ids.includes(s.id)) s.ackAt = at; });
      this._saveDemo();
    }
  },

  /** 확인 상태는 건드리지 않고 일부 값만 바꿈 (예: 다시 알린 시각) */
  async patch(id, fields) {
    if (this.mode === 'supabase') {
      const map = { nudgedAt: 'nudged_at' };
      const row = Object.fromEntries(Object.entries(fields).map(([k, v]) => [map[k] || k, v]));
      const { error } = await this.client.from('ceo_schedules').update(row).eq('id', id);
      if (error) throw error;
      await this._reload();
    } else {
      const s = this.data.schedules.find(x => x.id === id);
      if (s) { Object.assign(s, fields); this._saveDemo(); }
    }
  },

  /** CEO가 일정을 확인함 */
  async ack(id) {
    const at = new Date().toISOString();
    if (this.mode === 'supabase') {
      const { error } = await this.client.from('ceo_schedules').update({ ack_at: at }).eq('id', id);
      if (error) throw error;
      await this._reload();
    } else {
      const s = this.data.schedules.find(x => x.id === id);
      if (s) { s.ackAt = at; this._saveDemo(); }
    }
  },

  /** 대표 개인 일정 제목이 문장에 들어 있으면 '개인 일정'으로 바꿈 (비서톡으로 새지 않게 — 모든 메시지가 여길 지남) */
  maskPrivate(body) {
    if (this.role !== 'ceo') return body;   // 비서·기사는 개인 일정 이름을 모름 ('바쁨'만 보임)
    const titles = this.data.schedules.filter(s => s.visibility === 'private' && s.title && s.title.length >= 2).map(s => s.title).sort((a, b) => b.length - a.length);
    return titles.reduce((t, title) => t.split(title).join('개인 일정'), body);
  },

  /** ref: 관련 일정 id (비서 웹에서 '일정 열기'로 바로 이동) */
  async send(body, { urgent = false, ref = null } = {}) {
    const msg = { id: U.uid(), from: this.role, body: this.maskPrivate(String(body)).slice(0, 1000), urgent, ref, at: new Date().toISOString() };
    if (this.mode === 'supabase') {
      const { error } = await this.client.from('ceo_messages').insert({ ceo_id: this.ceoId, sender_id: this.user.id, sender_role: this.role, body: msg.body, urgent, ref_id: ref });
      if (error) throw error;
      await this._reload();
    } else {
      this.data.messages.push(msg);
      this._saveDemo();
    }
  },

  async saveProfile(patch) {
    this.data.profile = { ...this.data.profile, ...patch };
    if (this.mode === 'supabase') {
      if (this.role !== 'ceo') return; // 대표 설정은 대표만 바꿈
      const { error } = await this.client.from('ceo_profiles').update({ ...(patch.name ? { name: String(patch.name).trim().slice(0, 40) } : {}), settings: Object.fromEntries(Object.entries(this.data.profile).filter(([k]) => k !== 'name')) }).eq('id', this.ceoId);
      if (error) throw error;
    } else this._saveDemo();
  },

  // ───────── 회사 등록 (가입) · 계정 관리 ─────────
  /** 서버 함수 ceo-account 호출. 실패하면 쉬운 말 오류를 던짐 */
  async _account(body) {
    const { data, error } = await this.client.functions.invoke('ceo-account', { body });
    if (error) {
      let msg = '';
      try { msg = (await error.context.json()).error; } catch { /* 응답이 JSON 아님 */ }
      throw new Error(msg || '서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
    if (data && data.error) throw new Error(data.error);
    return data;
  },
  async signUp(form) { return this._account({ action: 'signup', ...form }); },
  /** 회원 탈퇴 — 비서 · 기사는 내 계정, 대표는 회사 전체를 지워요 (서버 ceo-account delete_self) */
  async deleteMe() {
    if (this.mode !== 'supabase') throw new Error('데모에서는 지울 계정이 없어요. 실제 계정에서는 여기서 바로 탈퇴할 수 있어요.');
    const r = await this._account({ action: 'delete_self', confirm: '탈퇴' });
    this.clearNativeAlarms();
    try { await this.client.auth.signOut(); } catch { /* 계정이 이미 없음 */ }
    try { Object.keys(localStorage).filter(k => /^(ceo|CEOP)_/i.test(k)).forEach(k => localStorage.removeItem(k)); } catch { /* */ }
    return r;
  },

  /** action: 'add_member' | 'reset_password' | 'remove_member' */
  async account(action, payload) {
    if (this.mode === 'supabase') {
      const r = await this._account({ action, ...payload });
      await this._reload(); this._emit();
      return r;
    }
    // 데모: 이 브라우저 안에서만 흉내 (비밀번호는 저장하지 않음)
    const list = this.data.members = this.members();
    const id = String(payload.loginId || '').trim().toLowerCase();
    const t = list.find(m => m.loginId === id);
    if (action === 'add_member') {
      if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(id)) throw new Error(`아이디 '${id}'는 쓸 수 없어요. 영어 소문자·숫자로 3~30자 (기호는 . _ - 만)`);
      if (t) throw new Error(`아이디 '${id}'는 이미 있어요. 다른 아이디로 정해 주세요.`);
      if (String(payload.password || '').length < 8) throw new Error('비밀번호는 8자 이상으로 정해 주세요.');
      if (!String(payload.name || '').trim()) throw new Error('이름을 넣어 주세요.');
      list.push({ loginId: id, name: payload.name.trim(), role: payload.role, phone: payload.phone || '' });
    } else if (!t) throw new Error('우리 회사 계정에서 찾지 못했어요.');
    else if (action === 'reset_password') { if (String(payload.password || '').length < 8) throw new Error('비밀번호는 8자 이상으로 정해 주세요.'); }
    else if (action === 'remove_member') {
      if (t.role === 'ceo') throw new Error('대표 계정은 지울 수 없어요. 해지는 고객센터로 문의해 주세요.');
      if (t.role === this.role && t.role === 'secretary' && list.filter(m => m.role === 'secretary').length === 1) throw new Error('내 계정은 여기서 지울 수 없어요.');
      this.data.members = list.filter(m => m !== t);
    }
    this._saveDemo();
    return { ok: true };
  },

  /** 로그인 화면의 '데모 둘러보기' — 서버가 연결돼 있어도 이 기기에서만 데모로 */
  enterDemo() { try { localStorage.setItem('CEOP_DEMO', '1'); } catch { /* */ } location.reload(); },
  exitDemo() { try { localStorage.removeItem('CEOP_DEMO'); } catch { /* */ } location.reload(); },

  resetDemo() { localStorage.removeItem(this.KEY); this._loadDemo(); this._emit(); },

  // ───────── 데모 모드 ─────────
  _loadDemo() {
    try { this.data = JSON.parse(localStorage.getItem(this.KEY)); } catch { this.data = null; }
    if (!this.data || !Array.isArray(this.data.schedules)) {
      this.data = Demo.build();
      localStorage.setItem(this.KEY, JSON.stringify(this.data));
    }
  },
  _saveDemo() { this._persistDemo(); this._emit(); },
  _persistDemo() { try { localStorage.setItem(this.KEY, JSON.stringify(this.data)); } catch { /* 저장소 막힘 */ } },

  // ───────── Supabase 모드 ─────────
  /** 발급받은 아이디 → 내부 로그인 주소 (예: kim → kim@ceoplanner.invalid) */
  loginEmail(id) {
    const v = String(id || '').trim().toLowerCase();
    return v.includes('@') ? v : v + '@' + ((window.CEOP_CONFIG || {}).LOGIN_DOMAIN || 'ceoplanner.invalid');
  },
  async signIn(id, password) {
    const { data, error } = await this.client.auth.signInWithPassword({ email: this.loginEmail(id), password });
    if (error) throw new Error(/invalid/i.test(error.message) ? '아이디 또는 비밀번호가 맞지 않아요.' : error.message);
    try { await this._afterLogin(data.user); }
    catch (err) { await this.client.auth.signOut(); throw err; }
    this.needsLogin = false; this.loginError = null;
    this._emit();
  },
  /** 폰에 예약해 둔 기상·출발 알림을 모두 지움 — 같은 앱에 다른 사람(비서·기사)이 로그인해도 앞 계정 알림이 안 울리게 (12/05, 12/04 점검) */
  clearNativeAlarms() {
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ceoAlarms) window.webkit.messageHandlers.ceoAlarms.postMessage('[]');
      else if (window.CEOAndroid && window.CEOAndroid.setAlarms) window.CEOAndroid.setAlarms('[]');
    } catch (e) { /* 웹에서는 할 것 없음 */ }
  },
  async signOut() {
    this.clearNativeAlarms();
    if (this.client) await this.client.auth.signOut();
    // 앱 묶음에서 비서 · 기사 화면을 나가면 첫 화면(대표 앱 시작 화면)으로 — 다음 사람이 누구든 로그인할 수 있게
    const home = (window.CEOP_CONFIG || {}).APP_BUNDLE && this.role !== 'ceo' ? this.pageFor('ceo') : null;
    if (home) location.replace(home); else location.reload();
  },
  /** 역할별 화면 주소 (이 묶음 안에 없으면 null) */
  pageFor(role) { const p = ((window.CEOP_CONFIG || {}).PAGES || {})[role]; return p || null; },

  async _afterLogin(user) {
    this.user = user;
    // CEO플래너에 등록된 계정인지, 이 화면에 맞는 역할인지 확인 (같은 서버의 다른 앱 계정은 막힘)
    const me = await this.client.from('ceo_profiles').select('role, company_id, login_id').eq('id', user.id).maybeSingle();
    if (me.error) throw me.error;
    if (!me.data) throw new Error('CEO플래너 계정이 아니에요. 회사에서 받은 아이디로 로그인해 주세요.');
    if (me.data.role !== this.role) {
      // 이 묶음 안에 그 역할 화면이 있으면 바로 넘어가요 (로그인은 그대로 유지) — 예: 아이폰 앱에 기사님이 로그인 → 배차표
      const go = this.pageFor(me.data.role);
      if (go) { location.replace(go); await new Promise(() => {}); }
      const where = { ceo: '대표 앱', secretary: '비서 웹', driver: '기사님 배차표' }[me.data.role];
      throw new Error(`이 아이디는 ${where}용이에요.`);
    }
    this.companyId = me.data.company_id; this.myLogin = me.data.login_id;
    if (this.role === 'ceo') this.ceoId = user.id;
    else {
      const { data, error } = await this.client.from('ceo_links').select('ceo_id').eq('member_id', user.id).eq('role', this.role).limit(1);
      if (error) throw error;
      this.ceoId = data && data[0] ? data[0].ceo_id : null;
      if (!this.ceoId) throw new Error('연결된 대표가 없어요. 관리자에게 연결을 요청해 주세요.');
    }
    await this._reload();
    this.client.channel('ceop-' + this.ceoId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ceo_schedules', filter: `ceo_id=eq.${this.ceoId}` }, () => this._reload().then(() => this._emit()))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ceo_messages', filter: `ceo_id=eq.${this.ceoId}` }, () => this._reload().then(() => this._emit()))
      .subscribe();
  },

  async _reload() {
    if (!this.ceoId) { this.data = this._empty(); return; }
    if (this.role === 'driver') return this._reloadDriver();
    // schedule_feed 뷰: 비서에게는 개인 일정을 서버에서 '바쁨'으로 가려서 내려줌
    const [sch, msg, prof, mem, co, ntc, pay] = await Promise.all([
      this.client.from('ceo_schedule_feed').select('*').eq('ceo_id', this.ceoId),
      // 최신 300개 (오래된 300개가 아니라) — 아래에서 다시 시간 순으로 뒤집어요
      this.client.from('ceo_messages').select('*').eq('ceo_id', this.ceoId).order('created_at', { ascending: false }).limit(300),
      this.client.from('ceo_profiles').select('name, settings').eq('id', this.ceoId).single(),
      this.companyId ? this.client.from('ceo_profiles').select('login_id, name, role, phone').eq('company_id', this.companyId) : Promise.resolve({ data: [] }),
      this.companyId ? this.client.from('ceo_companies').select('plan, trial_until, paid_until, extra_execs, next_plan, next_extra_execs').eq('id', this.companyId).maybeSingle() : Promise.resolve({ data: null }),
      this.client.from('ceo_notices').select('id, title, body, pinned, created_at').order('created_at', { ascending: false }).limit(30).then(r => r, () => ({ data: [] })),
      this.companyId ? this.client.from('ceo_payments').select('order_id, plan, kind, extra_execs, amount, vat_amount, status, method, approved_at, period_end, mode, created_at').eq('company_id', this.companyId).neq('status', 'READY').order('created_at', { ascending: false }).limit(12) : Promise.resolve({ data: [] }),
    ]);
    if (sch.error) throw sch.error;
    if (msg.error) throw msg.error;
    this.data = {
      profile: { name: prof.data?.name, ...(prof.data?.settings || {}) },
      schedules: (sch.data || []).map(r => this._fromRow(r)),
      company: co && co.data ? { plan: co.data.plan, trialUntil: co.data.trial_until, paidUntil: co.data.paid_until, extraExecs: co.data.extra_execs || 0, nextPlan: co.data.next_plan || null, nextExtraExecs: co.data.next_extra_execs ?? null } : null,
      payments: ((pay && pay.data) || []).map(r => ({ orderId: r.order_id, kind: r.kind || 'month', plan: r.plan, extraExecs: r.extra_execs, amount: r.amount, vat: r.vat_amount, status: r.status, method: r.method, approvedAt: r.approved_at, periodEnd: r.period_end, mode: r.mode })),
      notices: ((ntc && ntc.data) || []).map(r => ({ id: r.id, title: r.title, body: r.body || '', pinned: !!r.pinned, at: r.created_at })),
      members: (mem.data || []).map(r => ({ loginId: r.login_id, name: r.name, role: r.role, phone: r.phone || '' })),
      messages: (msg.data || []).slice().reverse().map(r => ({ id: r.id, from: r.sender_role, body: r.body, urgent: r.urgent, ref: r.ref_id, at: r.created_at })),
    };
  },

  /** 기사님: 기사 차량 일정만 (브리핑·개인 일정 없음) + 연락처. 메시지는 보내기만 */
  async _reloadDriver() {
    const [sch, prof] = await Promise.all([
      this.client.from('ceo_driver_feed').select('*').eq('ceo_id', this.ceoId),
      this.client.from('ceo_profiles').select('name, settings').eq('id', this.ceoId).single(),
    ]);
    if (sch.error) throw sch.error;
    const st = (prof.data && prof.data.settings) || {};
    this.data = { ...this._empty(), schedules: (sch.data || []).map(r => this._fromRow({ visibility: 'normal', briefing: {}, ...r })),
      profile: { name: prof.data?.name, secretaryName: st.secretaryName, secretaryPhone: st.secretaryPhone, driverName: st.driverName, prepMin: st.prepMin } };
  },

  _toRow(s) {
    return {
      id: s.id, ceo_id: this.ceoId, title: s.title, category: s.category, date: s.date,
      start_time: s.start, end_time: s.end || s.start, location: s.location || null,
      mode: s.mode || 'none', travel_min: s.travelMin || 0, buffer_min: s.bufferMin ?? 10,
      visibility: s.visibility || 'normal', trip: s.trip || null, briefing: s.briefing || {},
      status: s.status || 'scheduled', ack_at: s.ackAt || null, created_role: s.createdBy || this.role,
      origin: s.origin || null, nudged_at: s.nudgedAt || null, actual: s.actual || {}, series: s.series || null,
    };
  },
  // createdAt: ceo_schedule_feed 의 created_at (2026-11-25 보기에 추가 · 적용 전에는 null → 대표 앱 '방금 추가' 한 줄 안 보임)
  _fromRow(r) {
    return {
      id: r.id, title: r.title, category: r.category, date: r.date,
      start: String(r.start_time).slice(0, 5), end: String(r.end_time).slice(0, 5),
      location: r.location || '', mode: r.mode, travelMin: r.travel_min, bufferMin: r.buffer_min,
      visibility: r.visibility, trip: r.trip, briefing: r.briefing || {}, status: r.status,
      ackAt: r.ack_at, createdBy: r.created_role, createdAt: r.created_at || null, masked: !!r.masked, origin: r.origin || '', nudgedAt: r.nudged_at || null,
      actual: r.actual || {}, series: r.series || null, invitedAt: this._invitedAt(r.actual),
      pickupChanged: r.pickup_changed || (r.actual && r.actual.pickupChanged) || null,   // 기사 피드는 실제 기록 대신 이것만 내려줘요
    };
  },
};

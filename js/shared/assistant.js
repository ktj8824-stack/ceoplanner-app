/* =========================================
   CEO플래너 — AI 비서 (데모 해석기)
   지금은 서버 없이 정해진 말투만 알아듣는 규칙 기반 해석기예요.
   서버가 연결되면 interpret() 안쪽만 실제 AI 호출로 바꾸고,
   돌려주는 결과 모양(아래 '결과')은 그대로 씁니다.

   결과: { kind: 'answer' | 'action' | 'unknown',
           say: 화면에 보여 줄 말,
           lines: 확인 카드에 보여 줄 줄들,
           changes: [{ op: 'upsert'|'cancel', schedule }],
           notify: 비서에게 보낼 메시지 (ref 포함),
           draft: 상대방에게 보낼 문자 초안 }
   실제로 바꾸는 일은 화면 쪽(app.js)이 '이대로 할게요'를 누른 뒤에만 합니다.
   ========================================= */
(function (root) {
  const U = root.U || require('./utils.js');
  const Backtime = root.Backtime || require('./backtime.js');

  const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
  const CAT_WORDS = [
    [/점심|저녁|식사|만찬|오찬|접대/, 'dinner'], [/골프|라운딩|티오프/, 'golf'], [/회의|임원회의|이사회/, 'meeting'],
    [/출장|ktx|KTX|비행기/, 'trip'], [/행사|강연|세미나|시상/, 'event'], [/미팅|면담|만남|협의/, 'external'],
  ];

  const A = {
    EXAMPLES: ['길 막혀서 15분 늦어', '점심 30분 미뤄 줘', '목요일 오후 3시에 한빛전자 미팅 잡아 줘, 삼성동에서', '내일 첫 출발 몇 시야?'],

    /** ctx: { schedules, now(Date), profile } */
    interpret(text, ctx) {
      const t = String(text || '').trim();
      if (!t) return { kind: 'unknown', say: '말씀을 못 들었어요. 다시 한 번 말씀해 주세요.' };
      const now = ctx.now || new Date();
      const list = (ctx.schedules || []).filter(s => s.status !== 'cancelled');
      // 1) 숫자 말을 숫자로 ('한 시간' → '1 시간', '삼십 분' → '30 분')  2) 날짜를 먼저 읽기
      const n = this.normNum(t);
      const day = this.dateInfo(n, now);
      if (day.err) return { kind: 'answer', say: day.err };

      // '늦어/늦을/늦겠…'은 지연 알림, '늦춰/늦추'는 미루기
      if (/늦어|늦을|늦겠|늦는|늦었|늦게 도착|지연|막혀|막힘/.test(n) && !/미뤄|미루|늦춰|늦추/.test(n)) return this.delay(n, list, now, ctx);
      if (/취소/.test(n)) return this.cancel(n, list, now, day.ymd);
      if (/미뤄|미루|늦춰|늦추|당겨|옮겨|바꿔|변경/.test(n)) return this.move(n, list, now, day.ymd);
      if (/잡아|추가|등록|넣어|만들어/.test(n)) return this.create(n, list, now, ctx);
      if (/몇\s*시|언제|알려|뭐야|뭐 있|있어\?|일정은|끝나|마치/.test(n)) return this.ask(n, list, now, ctx);
      // 동사 없이 '내일 오전 10시 삼성동 미팅'처럼 날짜 + 시각 + 이름만 말해도 등록 카드로
      if (day.ymd && this.time(n) && this.titleOf(n, null)) return this.create(n, list, now, ctx);
      return { kind: 'unknown', say: '아직 그 말은 알아듣지 못해요. 아래 예시처럼 말씀해 주세요.' };
    },

    // ───────── 공통 ─────────
    /** 한글 숫자 → 숫자: '한 시간 반' → '1 시간 반', '열두 시' → '12 시', '삼십 분' → '30 분' */
    normNum(t) {
      const NATIVE = { 열한: 11, 열두: 12, 한: 1, 두: 2, 세: 3, 석: 3, 네: 4, 넉: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 스무: 20 };
      let out = t.replace(/(열한|열두|다섯|여섯|일곱|여덟|아홉|스무|한|두|세|석|네|넉|열)\s*(시간|시|분)/g, (m, w, u) => `${NATIVE[w]} ${u}`);
      const SINO = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
      out = out.replace(/([이삼사오]?십[일이삼사오육칠팔구]?|[일이삼사오육칠팔구])\s*분/g, (m, w) => {
        const [a, b] = w.includes('십') ? w.split('십') : ['', w];
        const v = w.includes('십') ? (a ? SINO[a] : 1) * 10 + (b ? SINO[b] : 0) : SINO[b];
        return `${v} 분`;
      });
      return out;
    },

    /** 날짜 읽기 + 없는 날짜(31일이 없는 달 등)는 되묻기 */
    dateInfo(t, now) {
      const ymd = this.date(t, now);
      const m = t.match(/(?:(\d{1,2})\s*월\s*)?(\d{1,2})\s*일/);
      if (ymd && m && !/요일/.test(t.slice(m.index, m.index + m[0].length + 2)) && Number(ymd.slice(8)) !== Number(m[2])) {
        const mon = m[1] ? Number(m[1]) : now.getMonth() + 1;
        return { ymd: null, err: `${mon}월에는 ${m[2]}일이 없어요. 날짜를 다시 말씀해 주세요.` };
      }
      return { ymd, err: '' };
    },

    /** 그날 이 시각 전에 끝나는 마지막 일정 장소 (그날 첫 일정이면 '' → 자택) — 기사님 대기 장소 */
    originBefore(list, date, start) {
      // 대표 개인 일정 장소는 출발지로 쓰지 않아요 (비서 · 기사님께 보이게 돼요)
      // 그날 첫 일정(앞 일정이 없거나 3시간 넘게 비면)은 비워 둬요 → 화면 · 배차표에서 '자택' (Backtime.defaultOrigin)
      const o = Backtime.defaultOrigin(list, { date, start, id: '' });
      return o === Backtime.HOME ? '' : o;
    },

    /** 비서에게 알릴 필요가 없는 일정 (대표 개인 일정) */
    isPrivate(s) { return s && s.visibility === 'private'; },

    plan(list, ymd, ctx) { return Backtime.planDay(list.filter(s => s.date === ymd), { prepMin: (ctx.profile || {}).prepMin }); },

    /** 지금 진행 중이거나 다음 일정 (오늘·내일) — skipPrivate 면 개인 일정은 건너뜀 */
    upcoming(list, now, skipPrivate) {
      const t = U.ymd(now);
      for (const ymd of [t, U.addDays(t, 1)]) {
        const hit = Backtime.planDay(list.filter(s => s.date === ymd && !(skipPrivate && this.isPrivate(s)))).find(({ p }) => p.endAt > now);
        if (hit) return hit.s;
      }
      return null;
    },

    /** '늦어요'를 알릴 다음 일정: 아직 시작 전이거나, 시작했어도 이동 중(도착 기록 없음)인 일정 */
    nextToReach(list, now) {
      const t = U.ymd(now);
      for (const ymd of [t, U.addDays(t, 1)]) {
        const hit = Backtime.planDay(list.filter(s => s.date === ymd && !this.isPrivate(s)))
          .find(({ s, p }) => p.endAt > now && !(p.startAt <= now && (s.mode === 'none' || !s.mode || (s.actual && s.actual.arriveAt))));
        if (hit) return hit.s;
      }
      return null;
    },

    /** 말에서 일정 고르기: (날짜를 말했으면 그날 안에서) 제목 단어 → 분류 단어 → 다음 일정 */
    pick(t, list, now, ymd) {
      if (ymd) list = list.filter(s => s.date === ymd);
      // '다음 미팅 · 다음 일정'이면 지금 진행 중인 일정은 빼고 아직 시작 안 한 일정에서 ('다음 주 · 다음 달'은 날짜 말)
      if (this.saysNext(t)) list = list.filter(s => U.at(s.date, s.start) > now);
      const future = list.filter(s => U.at(s.date, s.end || s.start) > now);
      // 2026-12-04 점검: 'LG 미팅 취소해 줘'가 진행 중인 '삼성 미팅'을 취소함
      //   '미팅'처럼 흔한 말이 모든 미팅에 맞아서 가장 이른 일정이 뽑혔어요.
      //   → 'LG'·'투자사' 같은 이름이 맞는 일정을 먼저 고르고, 말한 이름의 일정이 없으면 다른 일정을 고르지 않아요.
      const m = this.match(t, future);
      if (m.best.length) return this.soonest(m.best, now);
      if (m.missing) return null;
      const byTitle = future.filter(s => m.words.some(w => s.title && s.title.includes(w)));
      if (byTitle.length) return this.soonest(byTitle, now);
      for (const [re, cat] of CAT_WORDS) if (re.test(t)) {
        const byCat = future.filter(s => s.category === cat);
        if (byCat.length) return this.soonest(byCat, now);
      }
      if (ymd) return this.soonest(future, now) || null;
      return this.upcoming(list, now);
    },
    saysNext(t) { return /(^|[^다])다음(?!\s*(주|달|번|날))/.test(t); },
    /** 제목·분류 단어로 맞는 일정이 있는지 (취소처럼 조심할 때 '다음 일정'으로 넘어가지 않게) */
    named(t, list, now) {
      const future = list.filter(s => U.at(s.date, s.end || s.start) > now);
      const m = this.match(t, future);
      if (m.best.length) return true;
      if (m.missing) return false;
      if (future.some(s => s.title && m.words.some(w => s.title.includes(w)))) return true;
      return CAT_WORDS.some(([re, cat]) => re.test(t) && future.some(s => s.category === cat));
    },

    /** 말을 낱말로 (조사 떼기) — '점심을' → '점심', 'LG미팅에' → 'LG미팅' */
    words(t) {
      return t.replace(/[,.?!'"‘’“”]/g, ' ').split(/\s+/)
        .map(w => { const b = w.replace(/(에서|에게|이랑|하고|으로|을|를|은|는|이|가|도|만|에|로|랑)$/, '').replace(/님$/, ''); return b.length >= 2 ? b : w; })
        .filter(w => w.length >= 2);
    },
    /** '미팅 · 점심 · 골프'처럼 여러 일정에 두루 맞는 흔한 말 */
    generic(w) { return /^(일정|약속|스케줄)$/.test(w) || CAT_WORDS.some(([re]) => { const m = w.match(re); return m && m[0] === w; }); },
    /** 날짜·시각·순서 말 (이름이 아님) */
    stopWord(w) { return /\d/.test(w) || /^(오늘|내일|모레|다음|다다음|담주|이번|지난|아까|오전|오후|아침|낮|밤|새벽|[일월화수목금토]요일|첫|마지막|그|저|이)$/.test(w); },

    /** 일정 이름 맞추기
        best: 'LG' 같은 이름이 가장 많이 맞는 일정들 · missing: '○○ 미팅'처럼 말한 이름인데 맞는 일정이 없음 · words: 낱말 */
    match(t, list) {
      const words = this.words(t);
      const names = words.filter(w => !this.generic(w) && !this.stopWord(w));
      // 제목 · 만날 분 · 장소에서 찾아요 ('정민호 부사장님 미팅' → 만날 분이 정민호 부사장인 미팅)
      const text = s => [s.title, s.briefing && s.briefing.who, s.location].filter(Boolean).join(' ');
      const tokens = s => text(s).split(/\s+/).filter(x => x.length >= 2 && !this.generic(x));
      // 그 말이 들어 있거나, 'LG전자'처럼 일정 낱말('LG')로 시작하는 말이면 맞음
      const hit = (s, w) => !!s.title && (text(s).includes(w) || tokens(s).some(x => w.startsWith(x)));
      let best = [], top = 0;
      for (const s of list) {
        const score = names.filter(w => hit(s, w)).length;
        if (score > top) { top = score; best = [s]; } else if (score && score === top) best.push(s);
      }
      // '○○ 미팅' · '○○미팅'에서 ○○ = 대표님이 말한 일정 이름
      const asked = [];
      words.forEach((w, i) => {
        if (this.generic(w) || this.stopWord(w)) return;
        if (i + 1 < words.length && this.generic(words[i + 1])) asked.push(w);
        else { const g = w.match(/^(.{2,}?)(미팅|회의|점심|저녁|식사|골프|라운딩|면담|출장|행사)$/); if (g && !this.stopWord(g[1])) asked.push(g[1]); }
      });
      const missing = !best.length && asked.find(w => !list.some(s => hit(s, w))) || '';
      return { best, missing, words };
    },
    /** 말한 이름의 일정이 없을 때 그 이름 ('' 이면 없음) — pick 과 같은 범위에서 */
    missingName(t, list, now, ymd) {
      if (ymd) list = list.filter(s => s.date === ymd);
      if (this.saysNext(t)) list = list.filter(s => U.at(s.date, s.start) > now);
      return this.match(t, list.filter(s => U.at(s.date, s.end || s.start) > now)).missing;
    },
    notFound(name, ymd, now) { return { kind: 'answer', say: `${ymd ? `${this.relDay(ymd, now)} 일정에서 ` : ''}'${name}' 일정을 찾지 못했어요. 일정 이름을 다시 말씀해 주세요.` }; },
    soonest(arr, now) {
      const key = s => s.date + ' ' + s.start;
      const ahead = arr.filter(s => U.at(s.date, s.end || s.start) > now).sort((a, b) => key(a).localeCompare(key(b)));
      return ahead[0] || arr.sort((a, b) => key(a).localeCompare(key(b)))[0];
    },

    /** '오후 3시', '3시 반', '15:30', '12시 50분' → 'HH:MM' */
    time(t) {
      let m = t.match(/(\d{1,2}):(\d{2})/);
      if (m) return `${U.pad(+m[1])}:${m[2]}`;
      m = t.match(/(오전|오후|아침|저녁|밤|낮|새벽)?\s*(\d{1,2})\s*시\s*(반|(\d{1,2})\s*분)?/);
      if (!m) return null;
      let h = +m[2];
      const min = m[3] === '반' ? 30 : m[4] ? +m[4] : 0;
      if (/밤|새벽/.test(m[1] || '') && h === 12) h = 0;   // '밤 12시' = 자정 (create 에서 날짜를 하루 뒤로)
      else if (/오후|저녁|밤/.test(m[1] || '') && h < 12) h += 12;
      else if (!m[1] && h >= 1 && h <= 6) h += 12; // '3시' = 오후 3시로 봄
      if (h > 23 || min > 59) return null;
      return `${U.pad(h)}:${U.pad(min)}`;
    },

    /** '오늘·내일·모레·목요일·다음 주 화요일·11월 12일·12일' → 'YYYY-MM-DD' */
    date(t, now) {
      const today = U.ymd(now);
      if (/모레/.test(t)) return U.addDays(today, 2);
      if (/내일/.test(t)) return U.addDays(today, 1);
      if (/오늘/.test(t)) return today;
      let m = t.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
      if (m) {
        let y = now.getFullYear();
        if (+m[1] < now.getMonth() + 1) y += 1;
        return U.ymd(new Date(y, +m[1] - 1, +m[2]));
      }
      m = t.match(/(다다음\s*주|다음\s*주|담주)?\s*([일월화수목금토])요일/);
      if (m) {
        const target = WEEK.indexOf(m[2]);
        if (m[1]) { // 다음 주 = 월요일 시작 기준 다음 주 · 다다음 주 = 그다음 주
          const nextMon = U.addDays(today, 7 - ((now.getDay() + 6) % 7) + (/다다음/.test(m[1]) ? 7 : 0));
          return U.addDays(nextMon, (target + 6) % 7);
        }
        return U.addDays(today, (target - now.getDay() + 7) % 7);
      }
      m = t.match(/(\d{1,2})\s*일/);
      if (m && !/분/.test(t.slice(m.index, m.index + 4))) {
        const d = new Date(now.getFullYear(), now.getMonth(), +m[1]);
        if (d < new Date(now.getFullYear(), now.getMonth(), now.getDate())) d.setMonth(d.getMonth() + 1);
        return U.ymd(d);
      }
      return null;
    },

    minutes(t) {
      const h = t.match(/(\d+)\s*시간\s*(반)?/);
      const m = t.match(/(\d+)\s*분/);
      let n = 0;
      if (h) n += +h[1] * 60 + (h[2] ? 30 : 0);
      if (m) n += +m[1];
      if (!h && !m && /반\s*시간/.test(t)) n = 30;
      return n || null;
    },

    /** 받침에 맞는 조사: eul('점심') → '점심을', eul('미팅') → '미팅을', eul('회의') → '회의를' */
    batchim(w) { const c = String(w).trim().slice(-1).charCodeAt(0); return c >= 0xAC00 && c <= 0xD7A3 ? (c - 0xAC00) % 28 !== 0 : /[013678]$/.test(w); },
    eul(w) { return `'${w}'${this.batchim(w) ? '을' : '를'}`; },
    /** 시각 뒤 조사: '12:50으로' · '13:00로' · '12:45로' */
    ro(hm) { const m = hm.slice(-2); return `${hm}${m === '00' || m.endsWith('5') ? '로' : '으로'}`; },

    label(s) { return `${s.title} (${this.when(s)})`; },
    /** '11/14(토)' */
    dayLabel(ymd) { const d = U.at(ymd, '00:00'); return `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`; },

    when(s) {
      const d = U.at(s.date, '00:00');
      return `${d.getMonth() + 1}/${d.getDate()} ${s.start}`;
    },

    // ───────── 지연: "길 막혀서 15분 늦어" ─────────
    delay(t, list, now, ctx) {
      // 개인 일정은 비서·상대방에게 알릴 일이 아님. 이미 시작한 사내 회의 · 이미 도착한 일정에는 늦을 수 없으니 그다음 일정
      // 'LG 미팅에 늦어'인데 LG 미팅이 없으면 다른 일정으로 알리지 않고 되묻기
      const miss = this.missingName(t, list, now, null);
      if (miss) return this.notFound(miss, null, now);
      const named = this.named(t, list, now) ? this.pick(t, list.filter(x => !this.isPrivate(x)), now, null) : null;
      const s = named || this.nextToReach(list, now);
      if (!s) return { kind: 'answer', say: '지금 늦을 일정이 없어요.' };
      const n = this.minutes(t) || 10;
      const reason = /막혀|막힘|교통|차가/.test(t) ? '교통 체증으로 ' : '';
      const who = (s.briefing && s.briefing.who) ? `${s.briefing.who}님, ` : '';
      // 도착 예상 = 시작 + 늦는 분 (대표 앱 '10분 늦어요' · 비서 문자 초안과 같은 규칙 · Backtime.lateArrive)
      const at = U.hm(Backtime.lateArrive(s, n));
      return {
        kind: 'action',
        say: `'${s.title}'에 ${n}분 늦는다고 비서에게 알릴게요.`,
        lines: [`${s.title} · ${s.start} 시작`, `도착 예상 ${at}쯤 (${n}분 늦음)`, `비서에게 알림 + 상대방에게 보낼 문자 초안`],
        changes: [],
        notify: { body: `${reason}'${s.title}'에 ${n}분 정도 늦을 것 같아요 — ${at}쯤 도착해요. 상대방께 전달 부탁해요.`, ref: s.id },
        late: { id: s.id, min: n },
        draft: `${who}${reason}${n}분 정도 늦을 것 같습니다. ${at}쯤 도착할 예정입니다. 죄송합니다. 최대한 빨리 가겠습니다.`,
      };
    },

    // ───────── 변경: "점심 30분 미뤄 줘" · "투자사 점심 1시로 옮겨 줘" ─────────
    move(t, list, now, ymd) {
      const s = this.pick(t, list, now, ymd);
      const miss = !s && this.missingName(t, list, now, ymd);
      if (miss) return this.notFound(miss, ymd, now);
      if (!s) return { kind: 'answer', say: '바꿀 일정을 찾지 못했어요. 일정 이름을 같이 말씀해 주세요.' };
      if (s.masked) return { kind: 'answer', say: '그 일정은 바꿀 수 없어요.' };
      if (/장소|식당|가게|곳/.test(t) && !this.minutes(t) && !this.time(t)) return this.place(t, s);
      const from = U.at(s.date, s.start);
      let at = null;   // 새 시작 (날짜 포함 — 자정을 넘기면 다음 날 · 앞당겨 자정 전이면 전날)
      const abs = /(로|으로)\s*(미뤄|옮겨|바꿔|변경)|에\s*(해|하자)/.test(t) ? this.time(t) : null;
      if (abs) {
        at = U.at(s.date, abs);
        // '밤 12시로' · '미뤄'인데 더 이른 시각이 되면 다음 날로 (같은 날 새벽 = 이미 지난 시각이 되지 않게)
        if (/밤\s*12\s*시|자정/.test(t) || (/미뤄|늦춰|늦추/.test(t) && at < from)) at = U.addMin(at, 24 * 60);
      } else {
        const n = this.minutes(t);
        const sign = /당겨|앞당/.test(t) ? -1 : 1;
        if (!n) return { kind: 'answer', say: `${this.eul(s.title)} 몇 분 ${sign < 0 ? '당길지' : '미룰지'}, 또는 몇 시로 옮길지 같이 말씀해 주세요.` };
        at = U.addMin(from, sign * n);
      }
      // 새 시작이 이미 지난 시각이면 카드 대신 되묻기 (진행 중인 일정을 지난 시각으로 옮기지 않게)
      if (at < now) {
        const rest = list.filter(x => x.id !== s.id && !x.masked && U.at(x.date, x.start) > now).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
        const nx = rest.find(x => x.category === s.category) || rest[0];
        if (from <= now) return { kind: 'answer', say: `'${s.title}'${this.batchim(s.title) ? '은' : '는'} 이미 시작했어요.${nx ? ` 다음 일정 '${nx.title}'(${nx.date === s.date ? nx.start : this.when(nx)})${this.batchim(nx.title) ? '을' : '를'} 말씀하신 건가요? 일정 이름을 같이 말씀해 주세요.` : ' 어느 일정을 옮길지 이름을 같이 말씀해 주세요.'}` };
        return { kind: 'answer', say: `그러면 이미 지난 시각(${U.hm(at)})이 돼요. 몇 분 당길지, 또는 몇 시로 옮길지 다시 말씀해 주세요.` };
      }
      return this.moveCard(s, at, list, now);
    },

    /** 'AI가 낸 다른 시각' 버튼(예: '15:40으로')을 누르면 그 시각으로 다시 확인 카드 — alt: { id, date, start } */
    moveTo(alt, ctx) {
      const now = ctx.now || new Date();
      const list = (ctx.schedules || []).filter(s => s.status !== 'cancelled');
      const s = list.find(x => x.id === alt.id);
      if (!s) return { kind: 'answer', say: '그 일정을 찾지 못했어요.' };
      return this.moveCard(s, U.at(alt.date, alt.start), list, now);
    },

    /** 새 계획의 기사님 대기 시각이 이미 지났으면: 한 줄 안내 + 가장 빠른 가능한 시각(10분 단위)
        반환 null 또는 { line, alt: { id, date, start, label } } */
    driverPast(orig, next, now) {
      if (next.mode !== 'driver') return null;
      const p = Backtime.plan(next);
      if (!p.driverCallAt || p.driverCallAt >= now) return null;
      const late = Math.max(1, Math.ceil((now - p.driverCallAt) / 60000));
      const reach = U.addMin(now, Number(next.travelMin || 0) + Number(next.bufferMin ?? Backtime.DEFAULT_BUFFER_MIN));   // 지금 바로 출발하면
      // 가장 빠른 시각: 기사님 대기 시각이 지금 이후가 되도록 늦추고 10분 단위로 올림
      let at = new Date(U.at(next.date, next.start).getTime() + (now - p.driverCallAt));
      at.setSeconds(0, 0);
      const r = at.getMinutes() % 10; if (r) at = U.addMin(at, 10 - r);
      const start = U.hm(at);
      const fromAt = U.at(orig.date, orig.start);
      return {
        line: `기사님 대기 ${U.hm(p.driverCallAt)} · 이미 ${late}분 지났어요 · 지금 출발하면 ${U.hm(reach)} 도착`,
        // 원래 시각보다 늦어지면 '당기기'가 아니니 다른 시각은 내지 않아요
        alt: at < fromAt ? { id: orig.id, date: U.ymd(at), start, label: this.ro(start) } : null,
      };
    },

    /** 시각 변경 확인 카드 (s: 원래 일정, at: 새 시작) */
    moveCard(s, at, list, now) {
      const start = U.hm(at), date = U.ymd(at);
      const dur = U.diffMin(U.at(s.date, s.end || s.start), U.at(s.date, s.start));
      const end = U.hm(U.addMin(at, dur));
      const next = { ...s, date, start, end };
      const drv = this.driverPast(s, next, now);
      const all = [...list.filter(x => x.id !== s.id), next];
      const warns = [...Backtime.conflictsOn(all, date), ...Backtime.conflictsOn(all, U.addDays(date, 1))].filter(w => w.a === next || w.b === next);
      const priv = this.isPrivate(s);
      const moved = date !== s.date;
      const toLabel = moved ? `${this.dayLabel(date)} ${start}` : start;
      return {
        kind: 'action',
        say: `${this.eul(s.title)} ${moved ? `${this.dayLabel(date)} ` : ''}${this.ro(start)} 옮길까요?`,
        lines: [`${s.title}`, `${moved ? `${this.dayLabel(s.date)} ` : ''}${s.start}–${s.end} → ${toLabel}–${end}`, ...(moved ? [`날짜가 ${this.dayLabel(date)}로 바뀌어요`] : []), ...(drv ? [drv.line] : []), ...warns.map(w => `주의: ${w.msg}`), priv ? '개인 일정이라 비서에게는 알리지 않아요' : '바꾸면 비서에게 자동으로 알려요'],
        changes: [{ op: 'upsert', schedule: next }],
        alt: drv && drv.alt,
        notify: priv ? null : { body: `대표님이 '${s.title}' 시간을 ${s.start} → ${moved ? `${this.dayLabel(date)} ` : ''}${this.ro(start)} 바꿨어요. 상대방께 전달 부탁해요.`, ref: s.id },
      };
    },

    // ───────── 장소: "투자사 점심 장소 바꿔 줘" · "점심 장소 소담으로 바꿔 줘" ─────────
    place(t, s) {
      const m = t.match(/(?:장소|식당)\s*(?:을|를)?\s*(.+?)\s*(?:으로|로)\s*(?:바꿔|옮겨|변경)/);
      let to = m ? m[1].trim() : '';
      // '다른 곳으로 · 다른 데로' 는 새 장소 이름이 아니에요 → 비서에게 정해 달라고 부탁
      if (to.length < 2 || /^(다른|딴|좋은|괜찮은)\s*(곳|데|장소|식당|집)?$/.test(to)) to = '';
      const priv = this.isPrivate(s);
      if (to) {
        const next = { ...s, location: to };
        return {
          kind: 'action', say: `'${s.title}' 장소를 '${to}'${this.batchim(to) ? '으로' : '로'} 바꿀까요?`,
          lines: [s.title, `${s.location || '장소 없음'} → ${to}`, priv ? '개인 일정이라 비서에게는 알리지 않아요' : '바꾸면 비서에게 이동 시간 확인을 부탁해요'],
          changes: [{ op: 'upsert', schedule: next }],
          notify: priv ? null : { body: `대표님이 '${s.title}' 장소를 '${to}'(으)로 바꿨어요. 이동 시간 · 상대방 연락 확인 부탁해요.`, ref: s.id },
        };
      }
      if (priv) return { kind: 'answer', say: `${this.eul(s.title)} 어디로 바꿀지 같이 말씀해 주세요. 예: "장소 소담으로 바꿔 줘"` };
      return {
        kind: 'action', say: `'${s.title}' 장소를 바꿔 달라고 비서에게 부탁할게요.`,
        lines: [`${s.title} · 지금 장소 ${s.location || '없음'}`, '비서가 새 장소를 정하고 상대방께 연락해요'],
        changes: [],
        notify: { body: `대표님이 '${s.title}' (${this.when(s)}) 장소를 바꿔 달라고 하셨어요. 새 장소를 정해서 알려 주세요.`, ref: s.id },
      };
    },

    // ───────── 취소: "골프 취소해 줘" · "모레 일정 다 취소해 줘" ─────────
    cancel(t, list, now, ymd) {
      const all = /다\s*취소|모두|전부|싹/.test(t);
      const rel = ymd ? this.relDay(ymd, now) : '';
      if (all) {
        if (!ymd) return { kind: 'answer', say: '어느 날 일정을 모두 취소할까요? 예: "모레 일정 다 취소해 줘"' };
        const day = list.filter(s => s.date === ymd && !s.masked && U.at(s.date, s.end || s.start) > now).sort((a, b) => a.start.localeCompare(b.start));
        if (!day.length) return { kind: 'answer', say: `${rel}은 취소할 일정이 없어요.` };
        const shared = day.filter(s => !this.isPrivate(s));
        return {
          kind: 'action',
          say: `${rel} 일정 ${day.length}건을 모두 취소할까요?`,
          lines: [...day.map(s => this.label(s)), shared.length ? '취소하면 비서에게 알리고, 상대방 연락은 비서가 해요' : '개인 일정이라 비서에게는 알리지 않아요'],
          changes: day.map(s => ({ op: 'cancel', schedule: { ...s, status: 'cancelled' } })),
          notify: shared.length ? { body: `대표님이 ${rel} 일정 ${shared.length}건을 취소했어요: ${shared.map(s => this.label(s)).join(', ')}. 상대방께 연락 부탁해요.`, ref: shared[0].id } : null,
        };
      }
      // 말한 이름('LG 미팅')의 일정이 없으면 다른 미팅을 고르지 않고 되묻기
      const miss = this.missingName(t, list, now, ymd);
      if (miss) return this.notFound(miss, ymd, now);
      // 이름·분류를 말하지 않았고 날짜도 없으면, 엉뚱한 일정을 고르지 않게 되묻기
      if (!ymd && !this.named(t, list, now)) return { kind: 'answer', say: '어떤 일정을 취소할까요? 일정 이름이나 날짜를 같이 말씀해 주세요.' };
      const s = this.pick(t, list, now, ymd);
      if (!s || s.masked) return { kind: 'answer', say: ymd ? `${rel}은 취소할 일정을 찾지 못했어요.` : '취소할 일정을 찾지 못했어요.' };
      // 이름 없이 '미팅 취소해 줘'인데 미팅이 여러 개면, 가장 이른(진행 중일 수 있는) 미팅을 고르지 않고 되묻기
      const scope = list.filter(x => (!ymd || x.date === ymd) && !x.masked && U.at(x.date, x.end || x.start) > now);
      if (!this.match(t, scope).best.length) {
        const same = scope.filter(x => x.category === s.category);
        if (same.length > 1) return { kind: 'answer', say: `어느 일정을 취소할까요? ${same.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).slice(0, 3).map(x => `'${this.label(x)}'`).join(', ')} 중에서 이름을 같이 말씀해 주세요.` };
      }
      const priv = this.isPrivate(s);
      return {
        kind: 'action',
        say: `${this.eul(s.title)} 취소할까요?`,
        lines: [this.label(s), priv ? '개인 일정이라 비서에게는 알리지 않아요' : '취소하면 비서에게 알리고, 상대방 연락은 비서가 해요'],
        changes: [{ op: 'cancel', schedule: { ...s, status: 'cancelled' } }],
        notify: priv ? null : { body: `대표님이 '${this.label(s)}' 일정을 취소했어요. 상대방께 연락 부탁해요.`, ref: s.id },
      };
    },
    relDay(ymd, now) {
      const t = U.ymd(now);
      if (ymd === t) return '오늘';
      if (ymd === U.addDays(t, 1)) return '내일';
      if (ymd === U.addDays(t, 2)) return '모레';
      const d = U.at(ymd, '00:00');
      return `${d.getMonth() + 1}월 ${d.getDate()}일`;
    },

    // ───────── 등록: "목요일 오후 3시에 한빛전자 미팅 잡아 줘, 삼성동에서" ─────────
    create(t, list, now, ctx) {
      let date = this.date(t, now);
      const start = this.time(t);
      // '내일 밤 12시' = 모레 00:00 (자정은 다음 날)
      if (date && /밤\s*12\s*시/.test(t)) date = U.addDays(date, 1);
      if (!date || !start) return { kind: 'answer', say: `${!date ? '날짜를' : '시간을'} 같이 말씀해 주세요. 예: "목요일 오후 3시에 한빛전자 미팅 잡아 줘"` };
      const locM = t.match(/([^\s,]+(?:\s[^\s,]+)?)\s*에서/);
      let location = locM ? locM[1] : '';
      // '최상무님이랑' · '정민호 부사장님과' → 만날 분 (제목에서는 빼기)
      // 날짜·시각을 먼저 지운 말에서 찾아요 ('저녁 7시 최상무님이랑' 에서 '시'가 이름에 붙지 않게)
      const bare = this.stripWhen(t);
      const whoM = this.whoOf(bare);
      const who = whoM ? whoM.name : '';
      let title = this.titleOf(whoM ? bare.replace(whoM.raw, ' ') : bare, locM) || '새 일정';
      let category = 'external';
      for (const [re, cat] of CAT_WORDS) if (re.test(title)) { category = cat; break; }
      // '남서울 골프' 처럼 골프 앞 낱말은 골프장 이름으로 보고 장소에 넣음 (비서가 확인)
      let guessed = false;
      if (category === 'golf' && !location) {
        const g = title.match(/([^\s]+?)\s*(?:CC|cc|컨트리클럽|골프장)?\s*(?:골프|라운딩)/);
        if (g && g[1] && !/^(골프|라운딩)$/.test(g[1])) { location = g[1].replace(/(CC|cc)$/, '') + (/(CC|cc|컨트리|골프장)/.test(g[1]) ? '' : 'CC'); guessed = true; }
        // '골프 레이크사이드' 처럼 골프 뒤에 이름이 오면 그게 골프장 → 제목은 '골프'만
        const g2 = !location && title.match(/^(골프|라운딩)\s+([^\s]+?)(CC|cc|컨트리클럽|골프장)?$/);
        if (g2) { location = g2[2] + 'CC'; title = g2[1]; guessed = true; }
      }
      // '삼성동 미팅' 처럼 동네 이름 + 미팅이면 장소로
      if (!location && /^[가-힣]+동\s/.test(title)) location = title.split(' ')[0];
      const s = {
        id: U.uid(), title, category, date, start, end: U.hm(U.addMin(U.at(date, start), category === 'golf' ? 300 : 60)),
        location, origin: this.originBefore(list, date, start), mode: location ? 'driver' : 'none', travelMin: location ? (category === 'golf' ? 60 : 30) : 0, bufferMin: 10,
        visibility: 'normal', status: 'scheduled', briefing: who ? { who } : {}, createdBy: 'ceo', ackAt: new Date().toISOString(),
      };
      // 식사인데 장소를 안 말했으면, 대표님이 '좋았어요'라고 한 식당 2곳을 카드에서 고르게 (같은 분과 갔던 곳이 먼저)
      const L = root.Learn;
      const choices = category === 'dinner' && !location && L
        ? L.places(list.filter(x => !x.masked), { who }, 2).map(p => ({ location: p.name,
            sub: p.withThem ? `${p.withThem.who ? p.withThem.who.split(' ')[0] + '님과 ' : ''}${p.withThem.date.slice(5).replace('-', '/')} 좋았어요` : `좋았어요 ${p.good}번` }))
        : [];
      const d = U.at(date, '00:00');
      const all = [...list, s];
      const warns = [...Backtime.conflictsOn(all, date), ...Backtime.conflictsOn(all, U.addDays(date, 1))].filter(w => w.a === s || w.b === s);
      return {
        kind: 'action',
        say: `이렇게 등록할까요?`,
        lines: [title, `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEK[d.getDay()]}) ${start}–${s.end}`, location ? `${location}${guessed ? ' (골프장 이름 맞나요?)' : ''} · 기사 차량 · 이동 ${s.travelMin}분(임시)` : choices.length ? '장소: 아래 추천에서 고르거나, 그대로 두면 비서가 정해요' : '장소 없음 · 이동 없음', ...(who ? [`만날 분: ${who}님`] : []), ...warns.map(w => `주의: ${w.msg}`), '등록하면 비서에게 장소 · 이동 시간 확인을 부탁해요'],
        changes: [{ op: 'upsert', schedule: s }],
        choices,
        notify: { body: `대표님이 '${title}' (${d.getMonth() + 1}/${d.getDate()} ${start}) 일정을 직접 넣었어요. 장소 · 이동 시간 확인 부탁해요.`, ref: s.id },
      };
    },

    /** 날짜·시각 말 지우기 ('금요일 저녁 7시에' → ' ') */
    stripWhen(t) {
      return t
        .replace(/(다다음\s*주|다음\s*주|담주)?\s*[일월화수목금토]요일|오늘|내일|모레|\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}\s*일/g, ' ')
        .replace(/(오전|오후|아침|저녁|밤|낮|새벽)?\s*\d{1,2}\s*시\s*(반|\d{1,2}\s*분)?(에|쯤|경)?|\d{1,2}:\d{2}(에)?/g, ' ');
    },

    /** '최상무님이랑' · '정민호 부사장님과' → { raw, name } — 앞의 '에서·점심' 같은 말은 이름에서 빼요 */
    whoOf(t) {
      const m = t.match(/([가-힣]{2,4}(?:\s[가-힣]{2,4})?)님\s*(?:이랑|랑|과|와|하고)/);
      if (!m) return null;
      let name = m[1];
      const parts = name.split(' ');
      if (parts.length === 2 && /^(에서|에게|점심|저녁|아침|오전|오후|식사|미팅|회의|골프|그리고)$/.test(parts[0])) name = parts[1];
      return { raw: m[0].slice(m[0].indexOf(name)), name };
    },

    /** 말에서 날짜·시각·장소·동사를 빼고 남은 일정 이름 */
    titleOf(t, locM) {
      return this.stripWhen(t)
        .replace(locM ? locM[0] : /$^/, ' ')
        .replace(/(잡아|추가해|등록해|넣어|만들어)\s*(줘|주세요|줄래|라)?|일정|에\b|,/g, ' ')
        .replace(/\s+/g, ' ').trim().replace(/^에\s*/, '').replace(/\s*(을|를)$/, '');
    },

    // ───────── 질문: "내일 첫 출발 몇 시야?" · "오늘 일정 알려 줘" ─────────
    ask(t, list, now, ctx) {
      const ymd = this.date(t, now) || U.ymd(now);
      const rel = ymd === U.ymd(now) ? '오늘' : ymd === U.addDays(U.ymd(now), 1) ? '내일' : this.when({ date: ymd, start: '' }).trim();
      const day = this.plan(list, ymd, ctx);
      // 시각 앞에 붙일 말: 일정 날짜와 다른 날(전날 밤)이면 '오늘 밤'
      const at = d => (U.ymd(d) !== ymd ? (U.ymd(d) === U.ymd(now) ? '오늘 밤 ' : '전날 ') : '') + U.hm(d);
      if (/끝나|마치|퇴근/.test(t)) {
        if (!day.length) return { kind: 'answer', say: `${rel}은 일정이 없어요.` };
        // '점심 몇 시에 끝나?' 처럼 일정을 말하면 그 일정이 끝나는 시각
        const one = this.named(t, list.filter(x => x.date === ymd), U.at(ymd, '00:00')) && this.pick(t, list, U.at(ymd, '00:00'), ymd);
        if (one) { const hit = day.find(x => x.s.id === one.id); if (hit) return { kind: 'answer', say: `'${one.title}'${this.batchim(one.title) ? '은' : '는'} ${U.ymd(hit.p.endAt) !== ymd ? '다음 날 ' : ''}${U.hm(hit.p.endAt)}에 끝나요.` }; }
        const last = day.reduce((m, x) => x.p.endAt > m.p.endAt ? x : m);
        return { kind: 'answer', say: `${rel} 마지막 일정은 '${last.s.title}'이고 ${U.ymd(last.p.endAt) !== ymd ? '다음 날 ' : ''}${U.hm(last.p.endAt)}에 끝나요.` };
      }
      if (/출발|나가|기상|일어나/.test(t)) {
        const first = day.find(({ s, p }) => s.mode !== 'none' && (ymd !== U.ymd(now) || p.leaveAt > now));
        if (!first) return { kind: 'answer', say: `${rel}은 나가실 일정이 없어요.` };
        const { s, p } = first;
        return { kind: 'answer', say: `${rel} ${ymd === U.ymd(now) ? '다음' : '첫'} 출발은 ${at(p.leaveAt)}이에요. '${s.title}' ${s.start} 시작${p.driverCallAt ? `, 기사님은 ${at(p.driverCallAt)}부터 대기` : ''}${p.wakeAt ? `, 기상은 ${at(p.wakeAt)}` : ''}.` };
      }
      // '오늘 밤 · 저녁 · 오전 · 오후 일정' → 그 시간대만
      const PART = [[/밤|저녁/, '저녁', x => x.s.start >= '17:00'], [/오전|아침/, '오전', x => x.s.start < '12:00'], [/오후/, '오후', x => x.s.start >= '12:00']];
      const part = PART.find(([re]) => re.test(t));
      const pick = part ? day.filter(part[2]) : day;
      const lbl = part ? `${rel} ${part[1]}` : rel;
      if (!pick.length) return { kind: 'answer', say: `${lbl}에는 일정이 없어요.` };
      return { kind: 'answer', say: `${lbl} 일정 ${pick.length}건이에요. ` + pick.map(({ s }) => `${s.start} ${s.title}`).join(' · ') };
    },
  };

  root.Assistant = A;
  if (typeof module !== 'undefined') module.exports = A;
})(typeof window !== 'undefined' ? window : globalThis);

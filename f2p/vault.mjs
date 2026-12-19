import { SKU, CRESTS, remaining } from './catalog.mjs';
import { connect } from './vk.mjs';

const launch = location.search.slice(1);
const params = new URLSearchParams(launch);
const entry = document.getElementById('vault-entry');
let lang = (params.get('lang') || 'ru').startsWith('en') ? 'en' : 'ru';
const t = (ru, en) => (lang === 'en' ? en : ru);
const get = (id) => CRESTS.find((x) => x.id === id);
const node = (tag, cls, label) => {
  const el = document.createElement(tag);
  el.className = cls;
  if (label != null) el.textContent = label;
  return el;
};
const button = (label, fn, cls = 'kv-minor') => {
  const b = node('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
};
const art = (crest) => {
  const pic = node('img', 'kv-art');
  pic.alt = '';
  pic.src = crest ? './assets/trophy/' + crest.id + '.webp' : './f2p/chest.svg';
  pic.draggable = false;
  return pic;
};
const modal = node('dialog', 'kv');
modal.setAttribute('aria-labelledby', 'kv-title');
document.body.append(modal);
let state = null,
  mode,
  api,
  stage = 'home',
  selected = null,
  message = '',
  busy = false,
  retry = false;
let connected,
  timer,
  tick = 0;
const price = () => state.price + ' ₽';
const demo = () => mode === 'demo';
async function request(action, data = {}) {
  const r = await fetch('./api/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...data, launch: demo() ? '' : launch }),
    signal: AbortSignal.timeout(9000),
  });
  const payload = await r.json();
  if (!r.ok) throw new Error(payload.error || 'server');
  return payload;
}
async function configure() {
  if (!mode) {
    const res = await fetch('./api/config', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('server');
    mode = (await res.json()).mode;
    if (!['vk', 'demo'].includes(mode)) throw new Error('server');
  }
  if (mode === 'vk' && !api) {
    api = await Promise.race([
      connect(() => {
        tick = 0;
        setTimeout(() => sync(), 300);
      }),
      new Promise((_, fail) => setTimeout(() => fail(new Error('sdk')), 12000)),
    ]);
  }
}
function refreshBadge() {
  const hero = document.querySelector('#hub .hero-card');
  if (!hero) return;
  hero.querySelector('.kv-badge')?.remove();
  const crest = get(state?.equipped);
  if (!crest) return;
  const badge = button('', openVault, 'kv-badge');
  badge.setAttribute('aria-label', crest[lang]);
  badge.title = crest[lang];
  badge.style.setProperty('--ink', crest.color);
  badge.append(art(crest));
  hero.append(badge);
}
function attach(tab) {
  const shelf = document.querySelector('#hub .stall-shelf');
  const box = document.querySelector('#hub .gift');
  if (tab === 'hero') refreshBadge();
  const parent = tab === 'gifts' ? box : tab === 'shop' ? shelf : null;
  if (!parent || parent.querySelector('.kv-link')) return;
  const link = button('', openVault, 'kv-link');
  const copy = node('span', 'kv-label');
  copy.append(
    node('b', '', t('Ларец Кносса', 'Knossos Chest')),
    node('small', '', t('Гербы героя · Коллекция', 'Hero crests · Collection')),
  );
  link.append(art(null), copy, node('span', 'kv-arrow', '›'));
  if (tab === 'gifts') parent.insertBefore(link, parent.children[1] || null);
  else parent.append(link);
}
function poll() {
  clearTimeout(timer);
  if (modal.open && state?.pending && !demo() && tick++ < 40) {
    timer = setTimeout(() => {
      if (!busy) sync();
      else poll();
    }, 3000);
  }
}
async function perform(action = 'state', data = {}) {
  if (busy) return;
  busy = true;
  retry = false;
  message = '';
  paint();
  try {
    await (connected ??= configure().catch((e) => {
      connected = null;
      throw e;
    }));
    if (api && api.level < 2) {
      stage = 'login';
      return;
    }
    const result = await request(action, data);
    state = result;
    if (action === 'open') {
      stage = 'reveal';
      selected = result.reveal;
      window.__audio?.ui?.('gift', { rarity: 2 });
    } else if (action === 'equip') {
      selected = null;
      stage = 'home';
      message = result.equipped
        ? t('Герб украшает карточку героя.', 'Crest equipped on your hero card.')
        : t('Герб снят.', 'Crest removed.');
    } else if (action === 'order') {
      stage = 'home';
      tick = 0;
      if (!demo()) await api.pay(result.merchant);
    } else if (
      action === 'cancel' ||
      action === 'simulate' ||
      stage === 'login' ||
      (!result.pending && stage === 'cancel')
    ) {
      stage = 'home';
    }
    refreshBadge();
  } catch (e) {
    stage = 'home';
    retry = true;
    const auth = ['iframe', 'signature', 'login', 'sdk'].includes(e.message);
    message = auth
      ? t('Открой игру через VK Play и войди в аккаунт.', 'Open the game in VK Play and sign in.')
      : state
        ? t(
            'Проверь статус заказа перед повторной попыткой.',
            'Refresh the order status before trying again.',
          )
        : t(
            'Коллекция сейчас недоступна. Основная игра работает без неё.',
            'The collection is offline. The main game is still available.',
          );
    if (state && action !== 'state') {
      try {
        state = await request('state');
        refreshBadge();
      } catch {}
    }
  } finally {
    busy = false;
    paint();
    poll();
  }
}
const sync = () => perform();
function openVault() {
  if (!modal.open) modal.showModal();
  stage = 'home';
  selected = null;
  tick = 0;
  sync();
}
function view(s, id = null) {
  stage = s;
  selected = id;
  message = '';
  paint();
}
modal.addEventListener('close', () => clearTimeout(timer));
window.addEventListener('focus', () => {
  if (modal.open && state?.pending && !busy) sync();
});
function paint() {
  if (!modal.open) return;
  if (busy && state && modal.querySelector('.kv-body')) {
    modal.setAttribute('aria-busy', 'true');
    for (const b of modal.querySelectorAll('button:not(.kv-close)')) b.disabled = true;
    return;
  }
  modal.setAttribute('aria-busy', String(busy));
  const top = node('header', 'kv-head');
  const title = node('h2', '', t('Ларец Кносса', 'Knossos Chest'));
  title.id = 'kv-title';
  const close = button('×', () => modal.close(), 'kv-close');
  close.setAttribute('aria-label', t('Закрыть', 'Close'));
  const wordmark = node('div', 'kv-brand');
  wordmark.append(node('small', '', t('Лабиринт Минотавра', 'Minotaur’s Labyrinth')), title);
  top.append(wordmark);
  if (demo()) top.append(node('span', 'kv-demo', t('Демо · без списаний', 'Demo · no charges')));
  top.append(close);
  modal.replaceChildren(top);
  const panel = node('div', 'kv-body');
  modal.append(panel);
  const left = node('section', 'kv-display'),
    right = node('section', 'kv-collection');
  const note = (text) => node('p', 'kv-note', text);
  const primary = (text, fn) => button(text, fn, 'kv-primary');
  if (stage === 'login' && api) {
    panel.append(
      note(t('Для покупок войди в VK Play.', 'Sign in to VK Play for purchases.')),
      primary(
        api.level === 0 ? t('Войти', 'Sign in') : t('Регистрация в игре', 'Register in game'),
        api.login,
      ),
    );
    return;
  }
  if (!state) {
    panel.append(note(busy ? t('Загрузка коллекции…', 'Loading collection…') : message));
    if (!busy) panel.append(button(t('Повторить', 'Try again'), sync));
    return;
  }
  panel.append(left, right);
  const owned = state.owned,
    pool = remaining(owned);
  const selectedCrest = get(selected);
  const count = node('div', 'kv-count');
  count.append(
    node('h3', '', t('Гербы героя', 'Hero crests')),
    node('b', '', owned.length + ' / ' + CRESTS.length),
  );
  const grid = node('div', 'kv-grid');
  for (const crest of CRESTS) {
    const have = owned.includes(crest.id);
    const activeCrest = state.equipped === crest.id;
    const cell = button(
      '',
      () => view('inspect', crest.id),
      'kv-item' + (have ? ' have' : '') + (selected === crest.id ? ' chosen' : ''),
    );
    cell.style.setProperty('--ink', crest.color);
    cell.append(
      art(crest),
      node('span', '', crest[lang]),
      node(
        'small',
        '',
        activeCrest ? t('Надет', 'Equipped') : have ? t('Получен', 'Owned') : '1 / ' + pool.length,
      ),
    );
    grid.append(cell);
  }
  right.append(count, grid);
  if (pool.length) {
    const pct = (100 / pool.length).toLocaleString(lang, { maximumFractionDigits: 2 });
    right.append(
      note(
        t(
          'Внутри один новый герб. Шанс каждого из оставшихся — ',
          'One new crest per chest. Each missing crest has a chance of ',
        ) +
          '1/' +
          pool.length +
          ' (' +
          pct +
          '%). ' +
          t('Повторов нет.', 'No duplicates.'),
      ),
    );
  }
  right.append(
    note(
      t(
        'Гербы меняют вид карточки героя. Боевые характеристики остаются прежними. Обмен и продажа недоступны.',
        'Crests decorate your hero card. They give no combat bonus and cannot be traded or sold.',
      ),
    ),
  );
  const list = node('details', 'kv-history');
  list.append(
    node('summary', '', t('История открытий', 'Chest history') + ' · ' + state.history.length),
  );
  for (const row of state.history.slice().reverse()) {
    const item = node('div', 'kv-record');
    item.append(
      node('span', '', new Date(row.at).toLocaleDateString(lang) + ' · ' + get(row.crest)[lang]),
      node('b', '', row.rub ? (demo() ? t('Демо ', 'Demo ') : '') + row.rub + ' ₽' : t('Дар', 'Gift')),
    );
    list.append(item);
  }
  if (state.history.length) right.append(list);
  const scene = node(
    'div',
    'kv-scene' + (selectedCrest ? ' crest' : '') + (stage === 'reveal' ? ' reveal' : ''),
  );
  if (selectedCrest) scene.style.setProperty('--ink', selectedCrest.color);
  scene.append(art(selectedCrest));
  left.append(scene);
  const headline = (label) => left.append(node('h3', '', label));
  const back = button(t('К ларцу', 'Back to chest'), () => view('home'));
  if (selectedCrest) {
    if (stage === 'reveal') left.append(node('small', 'kv-earned', t('Новый герб', 'New crest')));
    headline(selectedCrest[lang]);
    if (owned.includes(selected)) {
      const wearing = state.equipped === selected;
      left.append(
        primary(wearing ? t('Снять', 'Unequip') : t('Надеть герб', 'Equip crest'), () =>
          perform('equip', { id: wearing ? null : selected }),
        ),
      );
    } else left.append(note(t('Ещё не получен', 'Not yet collected')));
    left.append(back);
  } else if (stage === 'cancel' && state.pending) {
    headline(t('Оплата не состоялась?', 'Payment not completed?'));
    left.append(
      note(
        t(
          'Если деньги списаны, проверь статус и не создавай новый заказ. Закрытие заказа не возвращает деньги.',
          'If charged, check status and do not pay again. Closing an order is not a refund.',
        ),
      ),
      primary(t('Проверить статус', 'Check status'), () => {
        stage = 'home';
        sync();
      }),
      button(t('Не платил, закрыть заказ', 'Not paid, close order'), () =>
        perform('cancel', { id: state.pending.id }),
      ),
    );
  } else if (state.ready) {
    headline(
      state.ready.free
        ? t('Первый ларец в дар', 'Your welcome gift')
        : t('Ларец получен', 'Chest received'),
    );
    left.append(
      note(
        state.ready.free
          ? t('Для открытия оплата не нужна.', 'No payment needed.')
          : t('Один герб ждёт тебя.', 'One crest awaits.'),
      ),
      primary(
        state.ready.free ? t('Открыть бесплатно', 'Open for free') : t('Открыть ларец', 'Open chest'),
        () => perform('open', { id: state.ready.id }),
      ),
    );
  } else if (state.review) {
    headline(t('Заказ проверяется', 'Order under review'));
    left.append(
      note(
        t(
          'Сохрани номер заказа и обратись в поддержку. Повторно платить не нужно. ',
          'Contact support with this order ID. Do not pay again. ',
        ) + state.review,
      ),
      button(t('Обновить статус', 'Check status'), sync),
    );
  } else if (!pool.length) {
    headline(t('Коллекция собрана', 'Collection complete'));
    left.append(note(t('Нажми на любой герб, чтобы надеть его.', 'Select a crest to equip it.')));
  } else if (state.pending) {
    headline(
      demo()
        ? t('Проверка покупки', 'Test checkout')
        : t('Ожидаем подтверждение', 'Awaiting confirmation'),
    );
    left.append(
      note(t('Заказ ', 'Order ') + state.pending.id.slice(0, 8) + ' · ' + state.pending.rub + ' ₽'),
    );
    if (demo())
      left.append(
        primary(t('Имитировать оплату', 'Simulate payment'), () =>
          perform('simulate', { id: state.pending.id }),
        ),
      );
    else left.append(primary(t('Проверить статус', 'Check status'), sync));
    left.append(button(t('Оплата не прошла', 'Payment cancelled'), () => view('cancel')));
  } else if (!state.canPay) {
    headline(t('Продажи недоступны', 'Purchases unavailable'));
    left.append(
      note(t('Пока поддерживаются только платежи в рублях.', 'Only RUB payments are supported.')),
    );
  } else if (stage === 'confirm') {
    headline(t('Один ларец · ', 'One chest · ') + price());
    left.append(
      note(
        demo()
          ? t('Тестовый заказ. Деньги не списываются.', 'Test order. No real charge.')
          : t(
              'Разовая покупка случайного герба через VK Play.',
              'One-time purchase of a random crest via VK Play.',
            ),
      ),
      primary(
        (demo()
          ? t('Создать демозаказ', 'Create test order')
          : t('Перейти к оплате', 'Continue to payment')) +
          ' · ' +
          price(),
        () => perform('order', { sku: SKU, price: state.price }),
      ),
      back,
    );
  } else {
    headline(t('Герб Кносса', 'Crest of Knossos'));
    left.append(
      note(t('Один из оставшихся гербов.', 'One of the missing crests.')),
      primary(
        (demo() ? t('Тест покупки', 'Try checkout') : t('Купить ларец', 'Buy a chest')) +
          ' · ' +
          price(),
        () => view('confirm'),
      ),
    );
  }
  if (message) {
    const hint = note(message);
    hint.setAttribute('role', 'status');
    left.append(hint);
    if (retry) left.append(button(t('Обновить', 'Refresh'), sync));
  }
}
let once = false;
window.addEventListener('knossos:hub', (ev) => {
  lang = ev.detail.lang === 'en' ? 'en' : 'ru';
  attach(ev.detail.tab);
  if (!once) {
    once = true;
    if (params.get('vault') === '1') openVault();
    else sync();
  }
});
if (entry) {
  entry.onclick = openVault;
  openVault();
} else if (document.querySelector('#hub .hub-body')?.dataset.screen) {
  attach(document.querySelector('#hub .hub-body').dataset.screen);
  sync();
}

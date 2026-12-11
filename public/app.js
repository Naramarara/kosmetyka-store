import { formattingLocale, getLanguage, languages, localizedContent, setLanguage, t, translateError } from './i18n.js';

const $ = selector => document.querySelector(selector);
const dialog = $('#dialog');
const content = $('#dialog-content');
const iconPaths = {
  account: '<circle cx="12" cy="7.5" r="3.2"/><path d="M5 20v-1.5c0-3 3.2-5 7-5s7 2 7 5V20"/>',
  bag: '<path d="M5 8h14l1 13H4L5 8z"/><path d="M9 9V6a3 3 0 0 1 6 0v3"/>',
  filter: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="#fffdfb"/><circle cx="15" cy="17" r="2" fill="#fffdfb"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
};
const icon = name => '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' + iconPaths[name] + '</svg>';
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const e = value => String(value ?? '').replace(/[&<>"']/g, character => escapes[character]);
const l = (source, values) => e(t(source, values));
const localized = (record, field) => localizedContent(record?.[field], record?.translations?.[getLanguage()]?.[field]);
const price = value => new Intl.NumberFormat(formattingLocale(), { style: 'currency', currency: 'UAH', currencyDisplay: 'narrowSymbol', minimumFractionDigits: value % 100 ? 2 : 0 }).format(value / 100);
const date = value => new Intl.DateTimeFormat(formattingLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
const actions = (action, label, classes = 'outline', extra = '') => `<button type="button" class="button ${classes}" data-action="${action}" ${extra}>${l(label)}</button>`;
const errorBox = '<p class="error" role="alert"></p>';
const carriers = { nova: 'Нова пошта', ukr: 'Укрпошта', courier: 'Кур’єр по Києву' };
const contacts = { telegram: 'Telegram', whatsapp: 'WhatsApp', email: 'Електронна пошта' };
const statuses = { pending: 'Очікує оплати', paid: 'Оплачено', failed: 'Не оплачено', expired: 'Час оплати минув', refunded: 'Повернено', processing: 'В обробці', shipped: 'Відправлено', delivered: 'Доставлено' };
const lookup = (object, key) => Object.hasOwn(object, key) ? object[key] : '';
const found = id => shop.products.find(product => product.id === id);
const staticText = [...document.querySelectorAll('[data-i18n], [data-i18n-attr]')].map(node => {
  const attribute = node.dataset.i18nAttr;
  return { node, attribute, source: attribute ? node.getAttribute(attribute) : node.textContent };
});
const controls = { categories: new Set(), brands: new Set(), inStock: false };
const initialOrder = () => ({ method: 'nova', city: '', branch: '', address: '', contact: '', contactValue: '', firstName: '', lastName: '', phone: '', bonus: '' });
let shop = { products: [], categories: [], cities: {}, user: null, purchaseCount: 0 };
let checkout = initialOrder();
let view = null;
let drawerTimer;
let cart = [];
try {
  const stored = JSON.parse(localStorage.getItem('shop-cart-v1') || '[]');
  if (Array.isArray(stored)) cart = stored.filter(item => item && Number.isInteger(item.quantity) && item.quantity > 0);
} catch { /* Start with an empty cart when browser storage is unavailable. */ }

async function api(path, body, method = 'POST') {
  const response = await fetch('/api' + path, body === undefined ? {} : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(translateError(data.error || 'Сталася помилка.'));
  return data;
}

function toast(message) {
  const node = $('#toast');
  node.textContent = t(message);
  node.hidden = false;
  clearTimeout(drawerTimer);
  drawerTimer = setTimeout(() => { node.hidden = true; }, 3000);
}

function show(title, markup, name, options = {}) {
  view = { name, ...options };
  dialog.classList.toggle('wide', !!options.wide);
  content.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${l(title)}</h2><button type="button" class="close" data-action="close" aria-label="${l('Закрити')}">${icon('close')}</button></div>${markup}`;
  if (!dialog.open) dialog.showModal();
}

function drawHeader() {
  $('#account-link').innerHTML = icon('account');
  $('#account-link').title = shop.user ? shop.user.login : t('Особистий кабінет');
  $('#cart-link').innerHTML = icon('bag') + `<span class="cart-count">${cart.reduce((sum, item) => sum + item.quantity, 0)}</span>`;
}

function renderLanguage() {
  document.documentElement.lang = getLanguage();
  $('#language').value = getLanguage();
  $('#language').title = languages[getLanguage()];
  $('#language-code').textContent = { uk: 'UA', ru: 'RU', en: 'EN' }[getLanguage()];
  for (const { node, attribute, source } of staticText) {
    if (attribute) node.setAttribute(attribute, t(source));
    else node.textContent = t(source);
  }
  if (shop.products.length) {
    renderFilters();
    renderCatalog();
  } else {
    $('#product-count').textContent = t('Завантажуємо товари…');
  }
  drawHeader();
}

function saveCart() {
  try { localStorage.setItem('shop-cart-v1', JSON.stringify(cart)); } catch { /* The current tab still retains the cart. */ }
  drawHeader();
}

function photo(product, { button = false, imageIndex = 0, attributes = '' } = {}) {
  const tag = button ? 'button' : 'div';
  const uploaded = product.images?.[imageIndex];
  const sheet = product.photo !== null && !uploaded;
  const index = Number(product.photo);
  const position = (index % 4) * 100 / 3 + '% ' + (index >= 4 ? 100 : 0) + '%';
  const name = e(localized(product, 'name'));
  const image = uploaded ? `<img alt="${name}" src="${e(uploaded)}">` : '';
  return `<${tag} ${button ? 'type="button"' : 'role="img"'} class="product-photo${sheet ? ' sheet' : ''}" ${sheet ? 'style="background-position:' + position + '"' : ''} aria-label="${name}" ${attributes}>${image}</${tag}>`;
}

function renderFilters() {
  const checkbox = (key, label, checked) => `<label><input type="checkbox" name="${key}" value="${e(label)}" ${checked ? 'checked' : ''}> ${key === 'brands' ? e(label) : l(label)}</label>`;
  const brands = [...new Set(shop.products.map(product => product.brand))].sort((first, second) => first.localeCompare(second, formattingLocale()));
  $('#filters').innerHTML = `<fieldset><legend>${l('Категорія')}</legend>${shop.categories.map(label => checkbox('categories', label, controls.categories.has(label))).join('')}</fieldset>
    <fieldset><legend>${l('Бренд')}</legend>${brands.map(label => checkbox('brands', label, controls.brands.has(label))).join('')}</fieldset>
    <fieldset><legend>${l('Наявність')}</legend>${checkbox('inStock', 'Тільки в наявності', controls.inStock)}</fieldset>
    <div class="group-actions">${actions('filters', 'Готово', 'primary')}${actions('clear-filters', 'Скинути')}</div>`;
}

function renderCatalog() {
  const chosen = [...[...controls.categories].map(label => t(label)), ...controls.brands, ...(controls.inStock ? [t('Тільки в наявності')] : [])];
  $('#filter-button').innerHTML = icon('filter') + ' ' + l('Фільтри') + (chosen.length ? ' (' + chosen.length + ')' : '');
  const filters = $('#filter-summary');
  filters.hidden = !chosen.length;
  filters.innerHTML = chosen.map(label => `<span class="chip">${e(label)}</span>`).join('');
  const matches = shop.products.filter(product =>
    (!controls.categories.size || controls.categories.has(product.category)) &&
    (!controls.brands.size || controls.brands.has(product.brand)) &&
    (!controls.inStock || product.variants.some(variant => variant.stock > 0)));
  const plural = new Intl.PluralRules(formattingLocale()).select(matches.length);
  const countLabel = { one: '{count} товар', few: '{count} товари' }[plural] || '{count} товарів';
  $('#product-count').textContent = t(countLabel, { count: matches.length });
  $('#products').innerHTML = matches.length ? matches.map(product => {
    const stocked = product.variants.filter(variant => variant.stock > 0);
    const minimum = Math.min(...(stocked.length ? stocked : product.variants).map(variant => variant.price));
    const target = `data-action="product" data-id="${product.id}"`;
    const hasDifferentPrices = new Set(product.variants.map(variant => variant.price)).size > 1;
    const name = localized(product, 'name');
    return `<article class="product">${photo(product, { button: true, attributes: target })}
      <div class="product-info"><p class="product-brand">${e(product.brand)}</p>
      <button type="button" class="product-name" ${target}>${e(name)}</button>
      <div class="product-bottom"><span class="product-price">${stocked.length ? (hasDifferentPrices ? l('від {price}', { price: price(minimum) }) : e(price(minimum))) : l('Немає в наявності')}</span>
      <button class="icon-link" type="button" ${target} aria-label="${l('Обрати варіант — {name}', { name })}">${icon('plus')}</button></div></div></article>`;
  }).join('') : `<p class="muted">${l('За цими фільтрами товарів немає.')}</p>`;
}

async function refresh() {
  shop = await api('/shop');
  renderFilters();
  renderCatalog();
  drawHeader();
}

function productDetails(product, variantId, imageIndex = 0) {
  if (!product) return;
  const selected = product.variants.find(variant => variant.id === variantId) || product.variants.find(variant => variant.stock > 0) || product.variants[0];
  const variants = product.variants.map(variant => {
    const swatch = variant.color ? `<span class="swatch" style="background:${e(variant.color)}" aria-hidden="true"></span>` : '';
    return `<button type="button" class="variant ${variant.stock ? '' : 'unavailable'}" aria-pressed="${variant.id === selected.id}" data-action="variant" data-id="${variant.id}">${swatch}<span>${e(localized(variant, 'name'))}</span></button>`;
  }).join('');
  const thumbnails = product.images.length > 1 ? '<div class="images">' + product.images.map((_, index) => photo(product, {
    button: true, imageIndex: index, attributes: `data-action="photo" data-id="${index}" aria-pressed="${index === imageIndex}"`,
  })).join('') + '</div>' : '';
  show(localized(product, 'name'), `<div class="detail"><div>${photo(product, { imageIndex })}${thumbnails}</div>
    <div><strong class="product-price">${price(selected.price)}</strong><p class="${selected.stock ? 'in-stock' : 'out-of-stock'}">${l(selected.stock ? 'В наявності' : 'Немає в наявності')}</p>
    <div class="labels" aria-label="${l('Варіанти товару')}">${variants}</div>
    ${actions('add', 'Додати в кошик', 'primary', selected.stock ? '' : 'disabled')}
    <p>${e(localized(product, 'description'))}</p><p><strong>${l('Склад')}</strong><br>${e(localized(product, 'ingredients'))}</p></div></div>`,
  'product', { product, selected, imageIndex });
}

function cartItems() {
  return cart.map(item => {
    const product = found(item.productId);
    return { ...item, product, variant: product?.variants.find(variant => variant.id === item.variantId) };
  });
}

function cartTotal() {
  return cartItems().reduce((sum, item) => sum + (item.variant?.price || 0) * item.quantity, 0);
}

function changeCart(product, variant, quantity) {
  const current = cart.find(item => item.variantId === variant.id);
  if (quantity > variant.stock) {
    toast(t('Доступно {count} шт.', { count: variant.stock }));
    return false;
  }
  if (quantity <= 0) cart = cart.filter(item => item !== current);
  else if (current) current.quantity = quantity;
  else cart.push({ productId: product.id, variantId: variant.id, quantity });
  saveCart();
  return true;
}

function renderCart() {
  if (!cart.length) {
    show('Кошик', `<p>${l('У кошику поки що немає товарів.')}</p>` + actions('close', 'До каталогу', 'primary'), 'cart');
    return;
  }
  const items = cartItems();
  const valid = items.every(item => item.variant && item.variant.stock >= item.quantity);
  const lines = items.map(item => `<div class="cart-row">${item.product ? photo(item.product) : '<div></div>'}
    <div><strong>${item.product ? e(localized(item.product, 'name')) : l('Товар недоступний')}</strong><p class="muted">${e(localized(item.variant, 'name'))} ${item.variant ? '· ' + price(item.variant.price) : ''}</p>
    ${!item.variant || item.variant.stock < item.quantity ? `<p class="error">${l('Перевірте доступну кількість.')}</p>` : ''}</div>
    <div class="quantity"><button type="button" data-action="quantity" data-id="${e(item.variantId)}" data-delta="-1" aria-label="${l('Зменшити кількість')}">−</button>
    <span>${item.quantity}</span><button type="button" data-action="quantity" data-id="${e(item.variantId)}" data-delta="1" aria-label="${l('Збільшити кількість')}" ${item.variant?.stock > item.quantity ? '' : 'disabled'}>+</button></div></div>`).join('');
  show('Кошик', lines + `<div class="totals"><div class="total">${l('Товари')} <span>${price(cartTotal())}</span></div></div>
    ${actions('checkout', 'Оформити замовлення', 'primary', valid ? '' : 'disabled')}`, 'cart');
}

function input(name, label, value = '', attributes = '', classes = '') {
  return `<label class="field ${classes}"><span>${l(label)}</span><input name="${name}" value="${e(value)}" ${attributes}></label>`;
}
function option(value, label, selected) {
  return `<option value="${e(value)}" ${value === selected ? 'selected' : ''}>${l(label)}</option>`;
}
function selectInput(name, label, options, selected, classes = '') {
  return `<label class="field ${classes}"><span>${l(label)}</span><select name="${name}">${options.map(([value, text]) => option(value, text, selected)).join('')}</select></label>`;
}
function locationLabel(source) {
  const number = source?.match(/^Відділення (.+)$/u)?.[1];
  return number ? t('Відділення {number}', { number }) : t(source || '');
}
function locationValue(input, candidates) {
  const normalized = (input || '').trim().toLocaleLowerCase();
  return candidates.find(value => value.toLocaleLowerCase() === normalized || locationLabel(value).toLocaleLowerCase() === normalized) || input;
}
function datalist(id, options) {
  return `<datalist id="${id}">${options.map(value => `<option value="${e(locationLabel(value))}"></option>`).join('')}</datalist>`;
}

function quoteLocally() {
  const subtotal = cartTotal();
  const shipping = checkout.method === 'courier' && shop.purchaseCount < 2 && subtotal < 200_000 ? (subtotal >= 100_000 ? 8000 : 15000) : 0;
  const limit = Math.max(0, Math.min(shop.user?.balance || 0, subtotal - Math.ceil(subtotal / 100)));
  const desired = Math.round(Number(checkout.bonus) * 100);
  const bonus = Number.isFinite(desired) ? Math.max(0, Math.min(limit, desired)) : 0;
  return { subtotal, shipping, bonus, limit, cashback: shop.user ? Math.round((subtotal - bonus) * 0.02) : 0, total: subtotal - bonus + shipping };
}

function totals(data) {
  return `<div>${l('Товари')} <span>${price(data.subtotal)}</span></div><div>${l('Доставка')} <span>${data.shipping ? price(data.shipping) : l('Безкоштовно')}</span></div>
    ${data.bonus ? `<div>${l('Списання бонусів')} <span>−${price(data.bonus)}</span></div>` : ''}
    ${shop.user ? `<div>${l('Кешбек')} <span>+${price(data.cashback)}</span></div>` : ''}
    <div class="total">${l('До сплати')} <span>${price(data.total)}</span></div>`;
}

function renderCheckout() {
  const quote = quoteLocally();
  const cityOptions = Object.keys(shop.cities);
  const branches = shop.cities[checkout.city]?.[checkout.method] || [];
  const deliveryField = checkout.method === 'courier'
    ? input('address', 'Адреса доставки', checkout.address, 'required maxlength="240" autocomplete="street-address"', 'full')
    : input('branch', 'Відділення', locationLabel(checkout.branch), `required list="branches" autocomplete="off" placeholder="${l('Почніть вводити номер')}"`, 'full') + datalist('branches', branches);
  const contactAttributes = { telegram: 'placeholder="@username"', whatsapp: 'type="tel" placeholder="+380…"', email: 'type="email" autocomplete="email"' };
  const contactField = checkout.contact ? input('contactValue', lookup(contacts, checkout.contact), checkout.contactValue, 'required ' + lookup(contactAttributes, checkout.contact), 'full') : '';
  show('Оформлення замовлення', `<form class="form" data-form="checkout"><div class="fields">
    ${input('firstName', 'Ім’я', checkout.firstName, 'required maxlength="80" autocomplete="given-name"')}
    ${input('lastName', 'Прізвище', checkout.lastName, 'required maxlength="80" autocomplete="family-name"')}
    ${input('phone', 'Номер телефону', checkout.phone, 'required type="tel" maxlength="22" autocomplete="tel"')}
    ${selectInput('contact', 'Додатковий спосіб зв’язку', [['', 'За телефоном отримувача'], ...Object.entries(contacts)], checkout.contact)}
    ${contactField}
    ${selectInput('method', 'Спосіб доставки', Object.entries(carriers), checkout.method)}
    ${input('city', 'Місто', locationLabel(checkout.city), `required list="cities" autocomplete="off" placeholder="${l('Почніть вводити назву')}"`)}${datalist('cities', checkout.method === 'courier' ? ['Київ'] : cityOptions)}
    ${deliveryField}
    ${shop.user && quote.limit > 0 ? input('bonus', t('Списати бонуси · до {amount}', { amount: price(quote.limit) }), checkout.bonus, 'type="number" min="0" step="0.01" max="' + quote.limit / 100 + '"', 'full') : ''}
    </div><div class="totals" id="checkout-totals">${totals(quote)}</div>${errorBox}
    <div class="form-footer">${actions('cart', 'До кошика')}<button class="button primary" type="submit">${l('Оплатити')}</button></div></form>`, 'checkout');
}

function renderPayment(order) {
  show('Тестова оплата', `<p class="note">${l('Замовлення №{number}. Підтвердження не списує реальні гроші.', { number: order.number })}</p>
    <p class="muted">${l('Товар зарезервовано до {time}.', { time: date(order.expires) })}</p>
    <div class="totals">${totals(order)}</div>${errorBox}<div class="group-actions">
    ${actions('payment', 'Підтвердити тестову оплату', 'primary', 'data-id="success"')}
    ${actions('payment', 'Скасувати оплату', 'outline', 'data-id="failure"')}</div>`, 'payment', { order });
}

function auth(mode = 'login', registration = {}) {
  const isNew = mode === 'register';
  if (mode === 'verify') {
    show('Підтвердження пошти', `<p>${l('Введіть код підтвердження для {email}.', { email: registration.email })}</p>
      <p class="note">${l('Тестовий код')}: <strong>${e(registration.testCode)}</strong></p>
      <form class="form" data-form="verify">${input('code', 'Код', '', 'required inputmode="numeric" maxlength="6" autocomplete="one-time-code"')}${errorBox}
      <div class="form-footer"><button class="button primary" type="submit">${l('Підтвердити')}</button>${actions('register', 'Повернутися')}</div></form>`, 'verify');
    return;
  }
  show(isNew ? 'Створити акаунт' : 'Вхід до акаунта', `<form class="form" data-form="${mode}">
    ${input('login', 'Логін', '', 'required minlength="3" maxlength="30" autocomplete="username"')}
    ${isNew ? input('email', 'Електронна пошта', '', 'required type="email" autocomplete="email"') : ''}
    ${input('password', 'Пароль', '', 'required type="password" maxlength="128" autocomplete="' + (isNew ? 'new-password" minlength="8"' : 'current-password"'))}
    ${errorBox}<div class="form-footer"><button type="submit" class="button primary">${l(isNew ? 'Зареєструватися' : 'Увійти')}</button>
    ${actions(isNew ? 'login' : 'register', isNew ? 'Уже є акаунт' : 'Створити акаунт')}</div></form>`, mode);
}

function orderItems(order) {
  return order.items.map(item => e(localized(item, 'name')) + ' · ' + e(localized(item, 'variant')) + ' × ' + item.quantity).join('<br>');
}

async function account() {
  if (!shop.user) return auth();
  if (shop.user.role === 'owner') return owner();
  const data = await api('/account');
  const history = data.orders.length ? data.orders.map(order => `<article class="section-card"><strong>${l('Замовлення №{number}', { number: order.number })}</strong><p>${l(statuses[order.status])}${order.fulfillment && order.status === 'paid' ? ' · ' + l(statuses[order.fulfillment]) : ''}</p>
    <p>${orderItems(order)}</p>
    <p>${price(order.total)} · ${e(date(order.created))}</p>${order.tracking ? `<p>${l('Накладна')}: ${e(order.tracking)}</p>` : ''}
    ${order.status === 'pending' ? actions('resume-payment', 'До оплати', 'outline', 'data-id="' + order.id + '"') : ''}</article>`).join('') : `<p class="muted">${l('Замовлень поки що немає.')}</p>`;
  const ledger = data.user.ledger.length ? '<ul class="entries">' + data.user.ledger.map(entry => `<li><span>${l(entry.reason)} · №${entry.order}<br><small class="muted">${e(date(entry.date))}</small></span><strong>${entry.amount > 0 ? '+' : '−'}${price(Math.abs(entry.amount))}</strong></li>`).join('') + '</ul>' : `<p class="muted">${l('Поки що немає нарахувань і списань.')}</p>`;
  show('Особистий кабінет', `<div class="group-actions"><strong>${e(data.user.login)}</strong>${actions('logout', 'Вийти')}</div>
    <section class="section-card"><h3>${l('Бонусний баланс')} · ${price(data.user.balance)}</h3>${ledger}</section>
    <section><h3>${l('Історія замовлень')}</h3>${history}</section>`, 'account', { orders: data.orders });
}

let pendingPayment = null;

async function owner(tab = 'orders') {
  if (!shop.user) return auth();
  if (shop.user.role !== 'owner') {
    show('Розділ власника', `<p>${l('Увійдіть під обліковим записом власника магазину.')}</p>` + actions('logout', 'Вийти з поточного акаунта'), 'owner');
    return;
  }
  const data = await api('/owner');
  const tabBar = `<div class="admin-toolbar">${actions('owner-tab', 'Замовлення', tab === 'orders' ? 'primary' : 'outline', 'data-id="orders"')}
    ${actions('owner-tab', 'Товари', tab === 'products' ? 'primary' : 'outline', 'data-id="products"')}${actions('logout', 'Вийти')}</div>`;
  if (tab === 'products') {
    const list = '<ul class="entries">' + data.products.map(product => `<li><span>${e(localized(product, 'name'))}<br><small class="muted">${e(product.brand)} · ${l('{count} вар.', { count: product.variants.length })}</small></span>
      ${actions('owner-edit', 'Редагувати', 'outline', 'data-id="' + product.id + '"')}</li>`).join('') + '</ul>';
    show('Розділ власника', tabBar + actions('owner-edit', 'Додати товар') + list, 'owner', { tab, data, wide: true });
    return;
  }
  const list = data.orders.map(order => {
    const delivery = [t(lookup(carriers, order.method)), locationLabel(order.city), order.address || locationLabel(order.branch)].map(e).join(' · ');
    const form = order.status === 'paid' ? `<form class="form" data-form="fulfillment" data-id="${order.id}"><div class="fields">
      ${selectInput('fulfillment', 'Статус виконання', ['processing', 'shipped', 'delivered'].map(status => [status, statuses[status]]), order.fulfillment)}
      ${order.method !== 'courier' ? input('tracking', 'Накладна', order.tracking, 'maxlength="60"') : ''}</div>${errorBox}
      <div class="form-footer"><button type="submit" class="button primary">${l('Зберегти')}</button>${actions('refund', 'Тестове повернення', 'outline', 'data-id="' + order.id + '"')}</div></form>` : '';
    return `<article class="section-card"><h3>${l('Замовлення №{number}', { number: order.number })}</h3><p><strong>${l(statuses[order.status])} · ${price(order.total)}</strong> · ${e(date(order.created))}</p>
      <p>${orderItems(order)}</p><p>${e(order.firstName)} ${e(order.lastName)} · ${e(order.phone)}</p>
      ${order.contact ? '<p>' + l(lookup(contacts, order.contact)) + ': ' + e(order.contactValue) + '</p>' : ''}
      <p>${delivery}</p>${form}</article>`;
  }).join('') || `<p class="muted">${l('Замовлень поки що немає.')}</p>`;
  show('Розділ власника', tabBar + list, 'owner', { tab, data, wide: true });
}

const alternateLanguages = ['ru', 'en'];
const productTranslationFields = ['name', 'description', 'ingredients'];

function textarea(name, label, value, required = false) {
  return `<label class="field full"><span>${l(label)}</span><textarea name="${name}" maxlength="3000" ${required ? 'required' : ''}>${e(value)}</textarea></label>`;
}

function translationEditor(product) {
  const sections = alternateLanguages.map(language => {
    const previous = product?.translations?.[language];
    return `<fieldset lang="${language}"><legend>${e(languages[language])}</legend><div class="fields">
      ${input('name-' + language, 'Назва', previous?.name, 'maxlength="120"', 'full')}
      ${textarea('description-' + language, 'Опис', previous?.description)}
      ${textarea('ingredients-' + language, 'Склад', previous?.ingredients)}
    </div></fieldset>`;
  }).join('');
  return `<details class="translation-editor"><summary>${l('Переклади товару')}</summary>
    <p class="muted">${l('Порожні поля використовують доступний переклад або український текст.')}</p>${sections}</details>`;
}

function readTranslations(fields, value) {
  return Object.fromEntries(alternateLanguages.map(language => [
    language, Object.fromEntries(fields.map(field => [field, value(field + '-' + language)])),
  ]));
}

function variantEditor(variant = {}) {
  return `<div class="variant-editor" data-variant="${e(variant.id)}">
    ${input('variant-name', 'Варіант', variant.name, 'required maxlength="80"')}
    ${input('variant-price', 'Ціна, ₴', variant.price == null ? '' : variant.price / 100, 'required type="number" min="0.01" step="0.01"')}
    ${input('variant-stock', 'Залишок', variant.stock ?? 0, 'required type="number" min="0" step="1"')}
    ${input('variant-color', 'Колір HEX', variant.color, 'maxlength="7" placeholder="#b86c80"')}
    ${actions('remove-variant', '×', 'outline', `aria-label="${l('Видалити варіант')}"`)}
    <details class="translation-editor variant-translations"><summary>${l('Переклади варіанта')}</summary><div class="fields">
      ${alternateLanguages.map(language => input('variant-name-' + language, languages[language], variant.translations?.[language]?.name, 'maxlength="80"')).join('')}
    </div></details></div>`;
}

function editProduct(product) {
  const existingImages = product?.images || [];
  const currentImages = existingImages.length ? `<label><input type="checkbox" name="replaceImages"> ${l('Замінити завантажені фото')}</label>` : '';
  show(product ? 'Редагувати товар' : 'Додати товар', `<form class="form" data-form="edit-product"><div class="fields">
    ${input('name', 'Назва', product?.name, 'required maxlength="120"')}
    ${input('brand', 'Бренд', product?.brand, 'required maxlength="70"')}
    ${selectInput('category', 'Категорія', shop.categories.map(category => [category, category]), product?.category, 'full')}
    ${textarea('description', 'Опис', product?.description, true)}${textarea('ingredients', 'Склад', product?.ingredients, true)}
    <label class="field full"><span>${l('Фото · до 4 файлів, до 2 МБ кожен')}</span><input name="photos" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
    </div>${currentImages}${translationEditor(product)}<div><h3>${l('Варіанти товару')}</h3><div id="variant-editors">${(product?.variants || [{}]).map(variantEditor).join('')}</div>
    ${actions('add-variant', 'Додати варіант')}</div>${errorBox}
    <div class="form-footer"><button class="button primary" type="submit">${l('Зберегти товар')}</button>${actions('owner-tab', 'До товарів', 'outline', 'data-id="products"')}</div></form>`,
  'edit-product', { product, existingImages, wide: true });
}

function readImage(file) {
  if (file.size > 2_000_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Фото має бути PNG, JPEG або WebP розміром до 2 МБ.');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result));
    reader.addEventListener('error', () => reject(new Error('Не вдалося прочитати фото.')));
    reader.readAsDataURL(file);
  });
}

async function saveProduct(form, data) {
  const existing = data.replaceImages ? [] : view.existingImages;
  const files = [...form.elements.photos.files];
  if (existing.length + files.length > 4) throw new Error('Можна додати до чотирьох фото.');
  const colors = /^#[a-f0-9]{6}$/i;
  const variants = [...form.querySelectorAll('[data-variant]')].map(row => {
    const value = fieldName => row.querySelector('[name="variant-' + fieldName + '"]').value;
    const color = value('color').trim();
    if (color && !colors.test(color)) throw new Error('Вкажіть колір у форматі #b86c80 або залиште поле порожнім.');
    const translations = readTranslations(['name'], value);
    return { id: row.dataset.variant || undefined, name: value('name'), price: Math.round(Number(value('price')) * 100), stock: Number(value('stock')), color, translations };
  });
  const images = [...existing, ...await Promise.all(files.map(readImage))];
  const product = view.product;
  const { name, brand, category, description, ingredients } = data;
  const translations = readTranslations(productTranslationFields, field => data[field]);
  await api('/owner/products' + (product ? '/' + product.id : ''), { name, brand, category, description, ingredients, variants, images, translations }, product ? 'PUT' : 'POST');
  await refresh();
  await owner('products');
  toast('Товар збережено.');
}

function shippingInfo() {
  show('Оплата та доставка', `<h3>${l('Нова пошта та Укрпошта')}</h3><p>${l('Доставка до відділень по Україні безкоштовна.')}</p>
    <h3>${l('Кур’єр по Києву')}</h3><p>${l('150 ₴ для кошика до 1 000 ₴, 80 ₴ від 1 000 ₴ та безкоштовно від 2 000 ₴. Після двох покупок в акаунті наступні доставки кур’єром безкоштовні за будь-якої суми.')}</p>
    <h3>${l('Оплата')}</h3><p>${l('У тестовому магазині оплата не списує кошти.')}</p>`, 'shipping');
}

function updateBranches() {
  const list = $('#branches');
  if (list) list.innerHTML = (shop.cities[checkout.city]?.[checkout.method] || []).map(value => '<option value="' + e(locationLabel(value)) + '"></option>').join('');
}

document.addEventListener('input', event => {
  const input = event.target;
  if (!input.closest('[data-form="checkout"]')) return;
  if (input.name === 'city') {
    checkout.city = locationValue(input.value, Object.keys(shop.cities));
    checkout.branch = '';
    const branch = input.form.elements.branch;
    if (branch) branch.value = '';
    updateBranches();
  } else if (input.name === 'branch') {
    checkout.branch = locationValue(input.value, shop.cities[checkout.city]?.[checkout.method] || []);
  } else {
    checkout[input.name] = input.value;
  }
  if (input.name === 'bonus') $('#checkout-totals').innerHTML = totals(quoteLocally());
});

document.addEventListener('change', event => {
  const target = event.target;
  if (target.id === 'language') {
    setLanguage(target.value);
    renderLanguage();
    return;
  }
  if (target.closest('#filters') && target.type === 'checkbox') {
    if (target.name === 'inStock') controls.inStock = target.checked;
    else if (target.checked) controls[target.name].add(target.value);
    else controls[target.name].delete(target.value);
    renderCatalog();
  }
  if (target.closest('[data-form="checkout"]') && ['method', 'contact'].includes(target.name)) {
    checkout[target.name] = target.value;
    if (target.name === 'method') {
      checkout.branch = '';
      if (checkout.method === 'courier') checkout.city = 'Київ';
    } else {
      checkout.contactValue = '';
    }
    renderCheckout();
    content.querySelector('[name="' + target.name + '"]')?.focus();
  }
});

function toggleFilters(force) {
  const panel = $('#filters');
  const open = force ?? panel.hidden;
  panel.hidden = !open;
  $('#filter-button').setAttribute('aria-expanded', String(open));
}

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) {
    if (!event.target.closest('.filter-anchor')) toggleFilters(false);
    return;
  }
  const { action, id } = button.dataset;
  try {
    switch (action) {
      case 'filters':
        toggleFilters();
        if (button.id !== 'filter-button') $('#filter-button').focus();
        break;
      case 'clear-filters':
        controls.categories.clear();
        controls.brands.clear();
        controls.inStock = false;
        renderFilters();
        renderCatalog();
        $('#filters').querySelector('input')?.focus();
        break;
      case 'close': dialog.close(); break;
      case 'shipping': shippingInfo(); break;
      case 'product': productDetails(found(id)); break;
      case 'variant':
        productDetails(view.product, id, view.imageIndex);
        content.querySelector('[data-id="' + id + '"]')?.focus();
        break;
      case 'photo': productDetails(view.product, view.selected.id, Number(id)); break;
      case 'add': {
        const count = cart.find(item => item.variantId === view.selected.id)?.quantity || 0;
        if (changeCart(view.product, view.selected, count + 1)) {
          dialog.close();
          toast('Додано в кошик.');
        }
        break;
      }
      case 'cart':
        if (pendingPayment?.expires > Date.now()) renderPayment(pendingPayment);
        else {
          await refresh();
          renderCart();
        }
        break;
      case 'quantity': {
        const item = cartItems().find(line => line.variantId === id);
        const next = item.quantity + Number(button.dataset.delta);
        if (!item.variant || next === 0) {
          cart = cart.filter(line => line.variantId !== id);
          saveCart();
        } else changeCart(item.product, item.variant, next);
        renderCart();
        break;
      }
      case 'checkout': renderCheckout(); break;
      case 'payment': {
        const order = await api('/orders/' + view.order.id + '/payment', { action: id });
        pendingPayment = null;
        if (order.status === 'paid') {
          for (const line of order.items) {
            const item = cart.find(entry => entry.variantId === line.variantId);
            if (item) item.quantity -= line.quantity;
          }
          cart = cart.filter(item => item.quantity > 0);
          checkout = initialOrder();
          saveCart();
          await refresh();
          show('Замовлення оформлено', `<p>${l('Тестову оплату замовлення №{number} підтверджено.', { number: order.number })}</p>` +
            (shop.user ? actions('account', 'Мої замовлення', 'primary') : actions('close', 'До каталогу', 'primary')), 'confirmed');
        } else {
          await refresh();
          renderCart();
          toast('Тестову оплату скасовано. Резерв знято.');
        }
        break;
      }
      case 'resume-payment': renderPayment(view.orders.find(order => order.id === id)); break;
      case 'account': await account(); break;
      case 'login':
      case 'register': auth(action); break;
      case 'logout':
        await api('/auth/logout', {});
        pendingPayment = null;
        await refresh();
        dialog.close();
        toast('Ви вийшли з акаунта.');
        break;
      case 'owner': await owner(); break;
      case 'owner-tab': await owner(id); break;
      case 'owner-edit': editProduct(view.data.products.find(product => product.id === id)); break;
      case 'add-variant': $('#variant-editors').insertAdjacentHTML('beforeend', variantEditor()); break;
      case 'remove-variant':
        if (content.querySelectorAll('.variant-editor').length > 1) button.closest('.variant-editor').remove();
        else toast('Потрібен щонайменше один варіант.');
        break;
      case 'refund':
        if (window.confirm(t('Підтвердити повне тестове повернення?'))) {
          await api('/owner/orders/' + id, { refund: true }, 'PUT');
          await owner();
          toast('Тестове повернення оформлено.');
        }
        break;
      default: break;
    }
  } catch (error) {
    const errorNode = content.querySelector('.error[role="alert"]');
    if (dialog.open && errorNode) errorNode.textContent = t(error.message);
    else toast(error.message);
  }
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('#filters').hidden) {
    toggleFilters(false);
    $('#filter-button').focus();
  }
});

document.addEventListener('submit', async event => {
  const form = event.target;
  const kind = form.dataset.form;
  if (!kind) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    if (kind === 'checkout') {
      const amount = Math.round(Number(data.bonus || 0) * 100);
      const city = locationValue(data.city, Object.keys(shop.cities));
      const branch = locationValue(data.branch, shop.cities[city]?.[data.method] || []);
      pendingPayment = await api('/orders', { ...data, city, branch, bonus: amount, items: cart });
      renderPayment(pendingPayment);
    } else if (kind === 'register') {
      auth('verify', await api('/auth/register', data));
    } else if (kind === 'login' || kind === 'verify') {
      await api('/auth/' + kind, data);
      await refresh();
      await account();
    } else if (kind === 'edit-product') {
      await saveProduct(form, data);
    } else if (kind === 'fulfillment') {
      await api('/owner/orders/' + form.dataset.id, data, 'PUT');
      await owner();
      toast('Замовлення оновлено.');
    }
  } catch (error) {
    form.querySelector('.error').textContent = t(error.message);
  } finally {
    if (submit) submit.disabled = false;
  }
});

dialog.addEventListener('close', () => {
  if (!dialog.open) view = null;
});
renderLanguage();
refresh().catch(error => { $('#product-count').textContent = error.message; });

import { createServer } from 'node:http';
import { randomBytes, randomInt, randomUUID, createHash, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { categories, products, deliveryLocations } from './catalog.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const dataDirectory = resolve(process.env.STORE_DATA_DIR || join(root, 'data'));
const assets = join(root, 'public');
const TEST_WINDOW = 15 * 60_000;
const SESSION_WINDOW = 30 * 24 * 60 * 60_000;
const token = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

mkdirSync(dataDirectory, { recursive: true });
const database = new DatabaseSync(join(dataDirectory, 'store.sqlite'));
database.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS store (id INTEGER PRIMARY KEY, document TEXT NOT NULL)');
const select = database.prepare('SELECT document FROM store WHERE id = 1');
const save = database.prepare('INSERT OR REPLACE INTO store (id, document) VALUES (1, ?)');

function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  return [salt, scryptSync(password, salt, 64).toString('hex')].join(':');
}

function verifyPassword(password, stored) {
  if (!stored || typeof password !== 'string' || password.length > 128) return false;
  return timingSafeEqual(Buffer.from(passwordHash(password, stored.split(':')[0])), Buffer.from(stored));
}

function initialState() {
  const password = process.env.STORE_OWNER_PASSWORD || token().slice(0, 20);
  if (!process.env.STORE_OWNER_PASSWORD) writeFileSync(join(dataDirectory, 'owner-access.txt'), 'Логін: owner\nПароль: ' + password + '\n', { mode: 0o600 });
  return {
    users: [{ id: randomUUID(), login: 'owner', email: null, password: passwordHash(password), role: 'owner', balance: 0, ledger: [] }],
    products: products.map(product => ({
      ...product, id: randomUUID(), images: [],
      variants: product.variants.map(variant => ({ ...variant, id: randomUUID() })),
    })),
    orders: [],
    sessions: [],
    registrations: [],
  };
}

function transact(callback) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const record = select.get();
    const state = record ? JSON.parse(record.document) : initialState();
    const now = Date.now();
    state.sessions = state.sessions.filter(session => session.expires > now);
    state.registrations = state.registrations.filter(registration => registration.expires > now);
    for (const order of state.orders) {
      if (order.status === 'pending' && order.expires <= now) order.status = 'expired';
    }
    const result = callback(state);
    save.run(JSON.stringify(state));
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function field(value, label, max, required = true) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if ((required && !normalized) || normalized.length > max) fail(400, 'Перевірте поле «' + label + '».');
  return normalized;
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^\+?(?:[() -]*\d){8,15}[() -]*$/;
const loginPattern = /^[\p{L}\p{N}_.-]{3,30}$/u;

function sessionContext(state, request, response) {
  const sessionToken = request.headers.cookie?.match(/(?:^|; )store_session=([A-Za-z0-9_-]+)/)?.[1];
  const existing = sessionToken && state.sessions.find(session => session.hash === digest(sessionToken));
  const session = existing || setSession(state, response);
  const user = state.users.find(account => account.id === session.userId);
  return { session, user };
}

function setSession(state, response, userId = null, cartKey = randomUUID()) {
  const secret = token();
  const session = { hash: digest(secret), userId, cartKey, expires: Date.now() + SESSION_WINDOW };
  state.sessions.push(session);
  response.setHeader('Set-Cookie', 'store_session=' + secret + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + SESSION_WINDOW / 1000);
  return session;
}

function replaceSession(state, response, session, userId = null) {
  state.sessions = state.sessions.filter(item => item !== session);
  setSession(state, response, userId, userId ? session.cartKey : undefined);
}

function userView(user) {
  return user ? { login: user.login, email: user.email, role: user.role, balance: Math.max(0, user.balance), ledger: user.ledger } : null;
}

function requireOwner(user) {
  if (user?.role !== 'owner') fail(403, 'Цей розділ доступний лише власнику.');
}

function heldOrders(state, excludeOrder) {
  const now = Date.now();
  return state.orders.filter(order => order.status === 'pending' && order.expires > now && order.id !== excludeOrder);
}

function reservedStock(state, variantId, excludeOrder) {
  return heldOrders(state, excludeOrder).reduce((total, order) =>
    total + order.items.filter(item => item.variantId === variantId).reduce((sum, item) => sum + item.quantity, 0), 0);
}

function reservedBonus(state, userId, excludeOrder) {
  return heldOrders(state, excludeOrder).filter(order => order.userId === userId).reduce((sum, order) => sum + order.bonus, 0);
}

function productView(state, product) {
  return {
    ...product,
    variants: product.variants.map(variant => ({
      ...variant,
      stock: Math.max(0, variant.stock - reservedStock(state, variant.id)),
    })),
  };
}

function orderAccess(order, session, user) {
  return order && (user?.role === 'owner' || (order.userId ? order.userId === user?.id : order.cartKey === session.cartKey));
}

function eligiblePurchases(state, user) {
  return user ? state.orders.filter(order => order.userId === user.id && order.status === 'paid').length : 0;
}

function deliveryFee(subtotal, method, purchaseCount) {
  if (method !== 'courier' || purchaseCount >= 2 || subtotal >= 200_000) return 0;
  return subtotal >= 100_000 ? 8_000 : 15_000;
}

function prepareItems(state, input, excludeOrder) {
  if (!Array.isArray(input) || !input.length || input.length > 100) fail(400, 'Кошик порожній або містить забагато позицій.');
  if (new Set(input.map(item => item?.variantId)).size !== input.length) fail(400, 'У кошику є повтори.');
  return input.map(item => {
    if (!item || !integer(item.quantity, 1, 999)) fail(400, 'Перевірте кількість товару.');
    const product = state.products.find(entry => entry.id === item.productId);
    const variant = product?.variants.find(entry => entry.id === item.variantId);
    if (!variant || variant.stock - reservedStock(state, variant.id, excludeOrder) < item.quantity) {
      fail(409, 'Потрібної кількості товару немає. Оновіть кошик.');
    }
    const translations = {};
    for (const language of ['ru', 'en']) {
      const name = product.translations?.[language]?.name;
      const variantName = variant.translations?.[language]?.name;
      if (name || variantName) translations[language] = { name, variant: variantName };
    }
    return { productId: product.id, variantId: variant.id, name: product.name, variant: variant.name, price: variant.price, quantity: item.quantity, translations };
  });
}

function checkoutQuote(state, user, body, excludeOrder) {
  const items = prepareItems(state, body.items, excludeOrder);
  if (!['nova', 'ukr', 'courier'].includes(body.method)) fail(400, 'Оберіть спосіб доставки.');
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const shipping = deliveryFee(subtotal, body.method, eligiblePurchases(state, user));
  const available = user ? Math.max(0, user.balance - reservedBonus(state, user.id, excludeOrder)) : 0;
  const bonusLimit = Math.min(available, subtotal - Math.ceil(subtotal / 100));
  const requested = body.bonus ?? 0;
  if (!integer(requested, 0, Number.MAX_SAFE_INTEGER)) fail(400, 'Перевірте суму бонусів.');
  if (requested > bonusLimit) fail(409, 'Доступно менше бонусів. Оновіть суму списання.');
  const cashback = user ? Math.round((subtotal - requested) * 0.02) : 0;
  return { items, subtotal, shipping, bonus: requested, bonusLimit, cashback, total: subtotal - requested + shipping };
}

function checkoutDetails(body) {
  const firstName = field(body.firstName, 'Ім’я', 80);
  const lastName = field(body.lastName, 'Прізвище', 80);
  const phone = field(body.phone, 'Телефон', 22);
  const city = field(body.city, 'Місто', 80);
  if (!phonePattern.test(phone)) fail(400, 'Вкажіть коректний номер телефону.');
  if (!Object.hasOwn(deliveryLocations, city)) fail(400, 'Оберіть місто зі списку.');
  const contact = body.contact || '';
  if (!['', 'telegram', 'whatsapp', 'email'].includes(contact)) fail(400, 'Оберіть спосіб зв’язку зі списку.');
  const contactValue = contact ? field(body.contactValue, 'Контакт', 254) : '';
  const patterns = { email: emailPattern, whatsapp: phonePattern, telegram: /^@?[a-z0-9_]{5,32}$/i };
  if (contact && !patterns[contact].test(contactValue)) fail(400, 'Перевірте дані для зв’язку.');
  if (body.method === 'courier') {
    if (city !== 'Київ') fail(400, 'Кур’єрська доставка доступна лише в Києві.');
    return { firstName, lastName, phone, city, contact, contactValue, address: field(body.address, 'Адреса', 240) };
  }
  const branch = field(body.branch, 'Відділення', 120);
  if (!deliveryLocations[city][body.method]?.includes(branch)) fail(400, 'Оберіть відділення зі списку.');
  return { firstName, lastName, phone, city, contact, contactValue, branch };
}

function credit(user, order, amount, reason) {
  if (!user || !amount) return;
  user.balance += amount;
  user.ledger.unshift({ order: order.number, amount, reason, date: new Date().toISOString() });
}

function updatePayment(state, order, action) {
  if (action === 'success' && order.status === 'paid') return order;
  if (order.status !== 'pending' || order.expires <= Date.now()) fail(409, 'Час оплати минув або платіж уже завершено.');
  if (action === 'failure') {
    order.status = 'failed';
    return order;
  }
  if (action !== 'success') fail(400, 'Невідома дія.');
  for (const item of order.items) {
    const variant = state.products.find(product => product.id === item.productId)?.variants.find(entry => entry.id === item.variantId);
    if (!variant || variant.stock < item.quantity) fail(409, 'Потрібної кількості вже немає.');
    variant.stock -= item.quantity;
  }
  const user = state.users.find(account => account.id === order.userId);
  credit(user, order, -order.bonus, 'Використано');
  credit(user, order, order.cashback, 'Нараховано кешбек');
  order.status = 'paid';
  order.fulfillment = 'processing';
  order.paidAt = new Date().toISOString();
  return order;
}

function refund(state, order) {
  if (order.status !== 'paid') fail(409, 'Повернути можна лише оплачене замовлення.');
  const user = state.users.find(account => account.id === order.userId);
  credit(user, order, order.bonus, 'Повернено списані бонуси');
  credit(user, order, -order.cashback, 'Скасовано кешбек');
  order.status = 'refunded';
  order.refundedAt = new Date().toISOString();
  return order;
}

function productTranslations(input, fields, existing) {
  if (input === undefined) return existing;
  const result = {};
  for (const language of ['ru', 'en']) {
    const localized = {};
    for (const [name, [label, maxLength]] of Object.entries(fields)) {
      const translation = field(input?.[language]?.[name], label, maxLength, false);
      if (translation) localized[name] = translation;
    }
    if (Object.keys(localized).length) result[language] = localized;
  }
  return result;
}

function editProduct(state, body, product) {
  const name = field(body.name, 'Назва', 120);
  const brand = field(body.brand, 'Бренд', 70);
  const category = field(body.category, 'Категорія', 80);
  const description = field(body.description, 'Опис', 3000);
  const ingredients = field(body.ingredients, 'Склад', 3000);
  if (!categories.includes(category)) fail(400, 'Оберіть категорію зі списку.');
  if (!Array.isArray(body.variants) || !body.variants.length || body.variants.length > 30) fail(400, 'Додайте від 1 до 30 варіантів.');
  const variants = body.variants.map(input => {
    const previous = product?.variants.find(item => item.id === input.id);
    if (input.id && !previous) fail(400, 'Варіант не знайдено.');
    if (!integer(input.price, 1, 100_000_000) || !integer(input.stock, 0, 1_000_000)) fail(400, 'Перевірте ціну та залишок.');
    if (previous && input.stock < reservedStock(state, previous.id)) fail(409, 'Залишок менший за зарезервовану кількість.');
    const color = /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : '';
    const translations = productTranslations(input.translations, { name: ['Варіант', 80] }, previous?.translations);
    return { id: previous?.id || randomUUID(), name: field(input.name, 'Варіант', 80), price: input.price, stock: input.stock, color, translations };
  });
  if (new Set(variants.map(item => item.id)).size !== variants.length) fail(400, 'Варіанти повторюються.');
  for (const item of product?.variants ?? []) {
    if (!variants.some(variant => variant.id === item.id) && reservedStock(state, item.id)) fail(409, 'Цей варіант зарезервований.');
  }
  const uploads = body.images ?? [];
  if (!Array.isArray(uploads) || uploads.length > 4) fail(400, 'Додайте до чотирьох фото.');
  const images = uploads.map(image => {
    const match = typeof image === 'string' && image.match(/^data:image\/(png|jpeg|webp);base64,([a-z0-9+/]+={0,2})$/i);
    if (!match || image.length > 2_800_000) fail(400, 'Фото має бути PNG, JPEG або WebP розміром до 2 МБ.');
    return image;
  });
  const translations = productTranslations(body.translations, { name: ['Назва', 120], description: ['Опис', 3000], ingredients: ['Склад', 3000] }, product?.translations);
  const updated = { id: product?.id || randomUUID(), photo: product?.photo ?? null, name, brand, category, description, ingredients, variants, images, translations };
  if (product) Object.assign(product, updated);
  else state.products.unshift(updated);
  return updated;
}

function handleApi(request, response, pathname, body) {
  return transact(state => {
    const { session, user } = sessionContext(state, request, response);
    const method = request.method;
    if (method === 'GET' && pathname === '/api/shop') {
      return { products: state.products.map(product => productView(state, product)), categories, cities: deliveryLocations, user: userView(user), purchaseCount: eligiblePurchases(state, user) };
    }
    if (method === 'GET' && pathname === '/api/account') {
      if (!user) fail(401, 'Увійдіть до акаунта.');
      return { user: userView(user), orders: state.orders.filter(order => order.userId === user.id) };
    }
    if (method === 'POST' && pathname === '/api/auth/register') {
      const login = field(body.login, 'Логін', 30);
      const email = field(body.email, 'Електронна пошта', 254).toLowerCase();
      if (!loginPattern.test(login) || !emailPattern.test(email) || typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) {
        fail(400, 'Вкажіть логін від 3 символів, коректну пошту та пароль від 8 символів.');
      }
      if (state.users.some(account => account.login.toLowerCase() === login.toLowerCase() || account.email === email)) fail(409, 'Такий логін або пошта вже використовуються.');
      const code = String(randomInt(100_000, 1_000_000));
      state.registrations = state.registrations.filter(entry => entry.cartKey !== session.cartKey);
      state.registrations.push({ cartKey: session.cartKey, login, email, password: passwordHash(body.password), code: digest(code), expires: Date.now() + 10 * 60_000 });
      return { email, testCode: code };
    }
    if (method === 'POST' && pathname === '/api/auth/verify') {
      const attempt = state.registrations.find(entry => entry.cartKey === session.cartKey);
      if (!attempt || digest(String(body.code)) !== attempt.code) fail(400, 'Код неправильний або термін його дії минув.');
      if (state.users.some(account => account.login.toLowerCase() === attempt.login.toLowerCase() || account.email === attempt.email)) fail(409, 'Такий логін або пошта вже використовуються.');
      const account = { id: randomUUID(), login: attempt.login, email: attempt.email, password: attempt.password, role: 'customer', balance: 0, ledger: [] };
      state.users.push(account);
      state.registrations = state.registrations.filter(entry => entry !== attempt);
      replaceSession(state, response, session, account.id);
      return userView(account);
    }
    if (method === 'POST' && pathname === '/api/auth/login') {
      const login = field(body.login, 'Логін', 30);
      const account = state.users.find(entry => entry.login.toLowerCase() === login.toLowerCase());
      if (!verifyPassword(body.password, account?.password)) fail(401, 'Неправильний логін або пароль.');
      replaceSession(state, response, session, account.id);
      return userView(account);
    }
    if (method === 'POST' && pathname === '/api/auth/logout') {
      replaceSession(state, response, session);
      return { ok: true };
    }
    if (method === 'POST' && pathname === '/api/quote') return checkoutQuote(state, user, body);
    if (method === 'POST' && pathname === '/api/orders') {
      const quote = checkoutQuote(state, user, body);
      const details = checkoutDetails(body);
      const order = {
        ...quote, ...details, id: randomUUID(), number: String(1001 + state.orders.length),
        userId: user?.id ?? null, cartKey: session.cartKey, method: body.method,
        status: 'pending', fulfillment: null, tracking: '', created: new Date().toISOString(), expires: Date.now() + TEST_WINDOW,
      };
      state.orders.unshift(order);
      return order;
    }
    const payment = pathname.match(/^\/api\/orders\/([\w-]+)\/payment$/);
    if (method === 'POST' && payment) {
      const order = state.orders.find(entry => entry.id === payment[1]);
      if (!orderAccess(order, session, user)) fail(404, 'Замовлення не знайдено.');
      return updatePayment(state, order, body.action);
    }
    if (pathname.startsWith('/api/owner')) {
      requireOwner(user);
      if (method === 'GET' && pathname === '/api/owner') return { products: state.products, orders: state.orders };
      if (method === 'POST' && pathname === '/api/owner/products') return editProduct(state, body);
      const productId = pathname.match(/^\/api\/owner\/products\/([\w-]+)$/)?.[1];
      if (method === 'PUT' && productId) {
        const product = state.products.find(entry => entry.id === productId);
        if (!product) fail(404, 'Товар не знайдено.');
        return editProduct(state, body, product);
      }
      const orderId = pathname.match(/^\/api\/owner\/orders\/([\w-]+)$/)?.[1];
      if (method === 'PUT' && orderId) {
        const order = state.orders.find(entry => entry.id === orderId);
        if (!order) fail(404, 'Замовлення не знайдено.');
        if (body.refund === true) return refund(state, order);
        if (order.status !== 'paid' || !['processing', 'shipped', 'delivered'].includes(body.fulfillment)) fail(400, 'Неможливо змінити статус.');
        order.fulfillment = body.fulfillment;
        order.tracking = order.method === 'courier' ? '' : field(body.tracking, 'Номер накладної', 60, false);
        return order;
      }
    }
    fail(404, 'Сторінку не знайдено.');
  });
}

async function readBody(request) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 12_000_000) fail(413, 'Запит завеликий.');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (typeof data !== 'object' || data === null || Array.isArray(data)) fail(400, 'Некоректний запит.');
    return data;
  } catch {
    fail(400, 'Некоректний запит.');
  }
}

const staticFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/hero.png': ['hero.png', 'image/png'],
  '/products.png': ['products.png', 'image/png'],
};

const server = createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'same-origin');
  const pathname = new URL(request.url, 'http://localhost').pathname;
  try {
    if (pathname.startsWith('/api/')) {
      if (request.method !== 'GET' && request.headers.origin && new URL(request.headers.origin).host !== request.headers.host) fail(403, 'Запит з іншого сайту відхилено.');
      const body = request.method === 'GET' ? {} : await readBody(request);
      const result = handleApi(request, response, pathname, body);
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(result));
      return;
    }
    const file = Object.hasOwn(staticFiles, pathname) && staticFiles[pathname];
    if (!file || request.method !== 'GET') fail(404, 'Сторінку не знайдено.');
    const content = readFileSync(join(assets, file[0]));
    response.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache' });
    response.end(content);
  } catch (error) {
    const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
    if (status === 500) console.error(error);
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ error: status === 500 ? 'Сталася помилка. Спробуйте ще раз.' : (error.status ? error.message : 'Файл не знайдено.') }));
  }
});

transact(() => null);
const port = Number(process.env.PORT || 4173);
const host = process.env.STORE_HOST || '127.0.0.1';
server.listen(port, host, () => console.log('Тестовий магазин: http://' + (host === '0.0.0.0' ? '127.0.0.1' : host) + ':' + server.address().port));

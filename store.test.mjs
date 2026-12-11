import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

function client(base) {
  let cookie = '';
  return async (path, body, method = 'POST', expected = 200) => {
    const response = await fetch(base + '/api' + path, {
      method: body === undefined ? 'GET' : method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const session = response.headers.get('set-cookie');
    if (session) cookie = session.split(';')[0];
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  };
}

test('checkout reserves stock, debits bonuses only on success, and makes Kyiv courier free from the third paid order', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kosmetyka-test-'));
  const server = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
    env: { ...process.env, PORT: '0', STORE_DATA_DIR: directory, STORE_OWNER_PASSWORD: 'test-owner-password' },
  });
  try {
    const output = await Promise.race([
      once(server.stdout, 'data').then(([chunk]) => chunk.toString()),
      once(server, 'exit').then(([code]) => { throw new Error('Server exited with code ' + code); }),
    ]);
    const base = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(base);
    const guest = client(base);
    const buyer = client(base);
    const owner = client(base);
    const { products } = await guest('/shop');
    const product = products[0];
    const variant = product.variants[0];
    const orderInput = {
      firstName: 'Олена', lastName: 'Тестова', phone: '+380501234567', city: 'Київ', address: 'Хрещатик, 1',
      method: 'courier', items: [{ productId: product.id, variantId: variant.id, quantity: 1 }],
    };

    await guest('/owner', {}, 'POST', 403);
    const registration = await buyer('/auth/register', { login: 'olena.test', email: 'olena@example.com', password: 'test-password' });
    await buyer('/auth/verify', { code: 'incorrect' }, 'POST', 400);
    await buyer('/auth/verify', { code: registration.testCode });
    await buyer('/auth/logout', {});
    await buyer('/auth/login', { login: 'olena.test', password: 'test-password' });
    await owner('/auth/login', { login: 'owner', password: 'test-owner-password' });
    const created = await owner('/owner/products', {
      name: 'Тестовий товар', brand: 'Тест', category: product.category,
      description: 'Тестовий опис', ingredients: 'Тестовий склад',
      variants: [{ name: '75 мл', stock: 1, price: 10000, translations: { en: { name: '75 ml' } } }], images: [],
      translations: { ru: { name: 'Тестовый товар' }, en: { name: 'Test product', ingredients: 'Test ingredients' } },
    });
    assert.equal(created.variants[0].stock, 1);
    const edited = await owner('/owner/products/' + created.id, {
      ...created, variants: [{ ...created.variants[0], stock: 2, price: 12500 }],
    }, 'PUT');
    assert.equal(edited.variants[0].price, 12500);
    assert.equal(edited.variants[0].stock, 2);
    assert.equal(edited.translations.en.ingredients, 'Test ingredients');
    assert.equal(edited.variants[0].translations.en.name, '75 ml');
    const translatedOrder = await guest('/orders', {
      ...orderInput, items: [{ productId: edited.id, variantId: edited.variants[0].id, quantity: 1 }],
    });
    assert.deepEqual(translatedOrder.items[0].translations.en, { name: 'Test product', variant: '75 ml' });
    await guest('/orders/' + translatedOrder.id + '/payment', { action: 'failure' });

    const first = await buyer('/orders', orderInput);
    assert.equal(first.shipping, 15000);
    assert.equal(first.cashback, Math.round(variant.price * .02));
    const currentStock = async () => (await guest('/shop')).products.find(item => item.id === product.id).variants[0].stock;
    assert.equal(await currentStock(), variant.stock - 1);
    await guest('/orders/' + first.id + '/payment', { action: 'success' }, 'POST', 404);
    const conflict = { ...orderInput, items: [{ ...orderInput.items[0], quantity: variant.stock }] };
    await guest('/orders', conflict, 'POST', 409);
    await buyer('/orders/' + first.id + '/payment', { action: 'success' });
    await buyer('/orders/' + first.id + '/payment', { action: 'success' });
    assert.equal(await currentStock(), variant.stock - 1);
    assert.equal((await buyer('/account')).user.balance, first.cashback);

    const second = await buyer('/orders', { ...orderInput, bonus: first.cashback });
    assert.equal(second.cashback, Math.round((variant.price - first.cashback) * .02));
    assert.equal(second.shipping, 15000);
    await buyer('/orders/' + second.id + '/payment', { action: 'success' });
    const third = await buyer('/orders', orderInput);
    assert.equal(third.shipping, 0);
    await buyer('/orders/' + third.id + '/payment', { action: 'failure' });
    assert.equal(await currentStock(), variant.stock - 2);
    await owner('/owner/orders/' + second.id, { fulfillment: 'delivered' }, 'PUT');
    const dashboard = await owner('/owner');
    assert.equal(dashboard.orders.find(order => order.id === second.id).fulfillment, 'delivered');
    await owner('/owner/orders/' + second.id, { refund: true }, 'PUT');
    assert.equal((await buyer('/account')).user.balance, first.cashback);

    const guestOrder = await guest('/orders', { ...orderInput, method: 'nova', branch: 'Відділення №1' });
    assert.equal(guestOrder.shipping, 0);
    assert.equal(guestOrder.cashback, 0);
    assert.equal((await guest('/orders/' + guestOrder.id + '/payment', { action: 'success' })).status, 'paid');
  } finally {
    if (server.exitCode === null) {
      server.kill();
      await once(server, 'exit');
    }
    await Promise.all(['store.sqlite', 'store.sqlite-wal', 'store.sqlite-shm'].map(name => rm(join(directory, name), { force: true })));
    await rmdir(directory);
  }
});

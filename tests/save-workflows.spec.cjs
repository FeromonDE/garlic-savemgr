const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const i18nDir = path.join(__dirname, '..', 'src', 'i18n');
const dictionaries = fs.readdirSync(i18nDir).filter(name => name.endsWith('.js')).sort()
  .map(name => fs.readFileSync(path.join(i18nDir, name), 'utf8')).join('\n');
const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui.html'), 'utf8')
  .replace('"__I18N_DICTIONARIES__";', () => dictionaries);

function makeSfo(format, width) {
  const entries = [
    { key: 'TITLE_ID', format: 0x0204, value: Buffer.from('PPSA25642\0') },
    { key: 'SAVEDATA_BLOCKS', format, value: Buffer.alloc(width) },
    { key: 'SYSTEM_BLOCKS', format, value: Buffer.alloc(width) },
  ];
  if (width === 8) {
    entries[1].value.writeBigUInt64LE(165n);
    entries[2].value.writeBigUInt64LE(165n);
  } else {
    entries[1].value.writeUInt32LE(165);
    entries[2].value.writeUInt32LE(165);
  }
  const keyOffset = 20 + entries.length * 16;
  const keys = [];
  let keyBytes = 0;
  for (const entry of entries) {
    entry.keyOffset = keyBytes;
    const encoded = Buffer.from(entry.key + '\0');
    keys.push(encoded);
    keyBytes += encoded.length;
  }
  const dataOffset = keyOffset + keyBytes;
  let valueBytes = 0;
  for (const entry of entries) {
    entry.valueOffset = valueBytes;
    valueBytes += entry.value.length;
  }
  const sfo = Buffer.alloc(dataOffset + valueBytes);
  sfo.writeUInt32LE(0x46535000, 0);
  sfo.writeUInt32LE(0x101, 4);
  sfo.writeUInt32LE(keyOffset, 8);
  sfo.writeUInt32LE(dataOffset, 12);
  sfo.writeUInt32LE(entries.length, 16);
  entries.forEach((entry, index) => {
    const offset = 20 + index * 16;
    sfo.writeUInt16LE(entry.keyOffset, offset);
    sfo.writeUInt16LE(entry.format, offset + 2);
    sfo.writeUInt32LE(entry.value.length, offset + 4);
    sfo.writeUInt32LE(entry.value.length, offset + 8);
    sfo.writeUInt32LE(entry.valueOffset, offset + 12);
    entry.value.copy(sfo, dataOffset + entry.valueOffset);
  });
  Buffer.concat(keys).copy(sfo, keyOffset);
  return sfo;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(entries, descriptor = false) {
  const parts = [], directory = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const path = Buffer.from(name), data = Buffer.from(value), crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    if (descriptor) local.writeUInt16LE(8, 6);
    else {
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(data.length, 22);
    }
    local.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, path, data);
    directory.push(central, path);
    offset += local.length + path.length + data.length;
    if (descriptor) {
      // v2.0.11 archives had a local descriptor but no central directory flag.
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(crc, 4);
      dd.writeUInt32LE(data.length, 8);
      dd.writeUInt32LE(data.length, 12);
      parts.push(dd);
      offset += dd.length;
    }
  }
  const cd = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

function zipNames(zip) {
  const end = zip.length - 22;
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16), pos = 0;
  const names = [];
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(offset + pos)).toBe(0x02014b50);
    const length = zip.readUInt16LE(offset + pos + 28);
    names.push(zip.subarray(offset + pos + 46, offset + pos + 46 + length).toString());
    pos += 46 + length + zip.readUInt16LE(offset + pos + 30) + zip.readUInt16LE(offset + pos + 32);
  }
  return names;
}

function json(route, body) {
  return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
}

async function openApp(page, handlers = {}, uid = '18c60ea3') {
  await page.route('http://savemgr.local/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/' || url.pathname === '/index.html')
      return route.fulfill({ contentType: 'text/html', body: ui });
    const handler = handlers[url.pathname];
    if (handler) return handler(route, url);
    if (url.pathname === '/api/users')
      return json(route, { users: [{ id: '18c60ea3', name: 'test-user' }] });
    if (url.pathname === '/api/saves') return json(route, { saves: [] });
    if (url.pathname === '/api/transfer_begin')
      return json(route, { ok: true, id: '0123456789abcdef' });
    return json(route, { ok: true });
  });
  await page.goto('/');
  await page.waitForFunction(uid => typeof encDrop === 'function' && curUid === uid, uid);
}

async function openEncrypt(page) {
  await page.locator('nav .tab[data-tab="encrypt"]').click();
  await expect(page.getByRole('button', { name: 'Browse ZIP', exact: true })).toBeVisible();
}

test('decrypted ZIP download reports a JSON error and can be retried', async ({ page }) => {
  const message = 'Cannot read original PFS geometry for export';
  let failExport = true;
  await openApp(page, {
    '/api/download': route => failExport
      ? json(route, { error: message })
      : route.fulfill({
        contentType: 'application/zip',
        headers: { 'X-Garlic-Profile-Id': '18c60ea3' },
        body: storedZip([['game.details', 'mapName=gizeh']]),
      }),
  });
  await page.evaluate(() => {
    S = [{ title_id: 'PPSA26786', save_name: 'sdimg_GAME-SLOT0' }];
    si = 0;
    mt = true;
    renderTB();
  });
  const button = page.getByRole('button', { name: 'Download Decrypted Zip', exact: true });
  const downloads = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));

  await button.click();
  await expect(page.locator('#log')).toContainText('Error: ' + message);
  expect(downloads).toEqual([]);

  failExport = false;
  const downloaded = page.waitForEvent('download');
  await button.click();
  expect((await downloaded).suggestedFilename()).toBe('PPSA26786_sdimg_GAME-SLOT0.zip');
});

test('batch decrypt preserves HTOS folders without duplicate root sidecars', async ({ page }) => {
  await openApp(page);
  const first = storedZip([
    ['sdimg_DATA/sce_sys/param.sfo', 'sfo'],
    ['chives.json', '{"schema_version":1}'],
  ]);
  const second = storedZip([
    ['sdimg_DATA/sce_sys/param.sfo', 'sfo2'],
    ['chives.json', '{"schema_version":1,"other":2}'],
  ]);
  const output = await page.evaluate(async ({ first, second }) => {
    const archive = createDecryptArchive();
    await archive.add(new Blob([new Uint8Array(first)]), 'sdimg_DATA');
    await archive.add(new Blob([new Uint8Array(second)]), 'sdimg_DATA');
    return Array.from(new Uint8Array(await archive.build().arrayBuffer()));
  }, { first: Array.from(first), second: Array.from(second) });
  expect(zipNames(Buffer.from(output)).sort()).toEqual([
    'chives.json', 'sdimg_DATA/sce_sys/param.sfo',
    'sdimg_DATA_2/chives.json', 'sdimg_DATA_2/sce_sys/param.sfo',
  ]);
});

const oldChives = {
  schema_version: 1,
  platform: 'PS5',
  title_id: 'PPSA25642',
  encrypted_name: 'sdimg_AchievementsSaveData',
  original_image_size_bytes: 33554432,
  pfs: {
    version: 2,
    block_size_bytes: 32768,
    block_count: 1024,
    mode_raw: 13,
    backup_header_count: 1,
    fs_ext: 0,
  },
};

for (const legacy of [false, true]) {
  test(`Encrypt accepts a ZIP and ${legacy ? 'keeps the fallback name without' : 'preserves'} encrypted_name`, async ({ page }) => {
    let uploaded = false;
    await openApp(page, {
      '/api/encrypt_upload': async route => {
        uploaded = true;
        expect(route.request().headers()['x-garlic-transfer']).toBe('0123456789abcdef');
        await json(route, { ok: true, size: 21626880, warning: '',
          ...(legacy ? {} : { encrypted_name: 'sdimg_DATA' }) });
      },
      '/api/encrypt_download': route => route.fulfill({
        contentType: 'application/zip', body: Buffer.from([2, 0]),
      }),
    });
    await openEncrypt(page);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Browse ZIP', exact: true }).click();
    await (await chooser).setFiles({ name: 'ff.zip', mimeType: 'application/zip', buffer: storedZip([['ff/sce_sys/param.sfo', makeSfo(0x0004,8)], ['ff/chives.json', Buffer.from(JSON.stringify(oldChives))]]) });
    await expect(page.locator('#encryptSelection')).toContainText('1 ZIP archive(s): ff.zip');
    const downloaded = page.waitForEvent('download');
    await page.locator('#encryptSelection').getByRole('button', { name: 'Encrypt', exact: true }).click();
    expect((await downloaded).suggestedFilename()).toBe(legacy ? 'ff_enc.zip' : 'sdimg_DATA.zip');
    await expect(page.locator('#log')).toContainText('Encrypted save download started');
    expect(uploaded).toBe(true);
  });
}

for (const [label, format, width] of [
  ['0x0004 eight-byte', 0x0004, 8],
  ['0x0404 four-byte', 0x0404, 4],
]) {
  test(`folder encryption recovers legacy geometry from ${label} SFO fields`, async ({ page }) => {
    let geometry = null;
    const uploads = [];
    await openApp(page, {
      '/api/create_pfs': async route => {
        geometry = route.request().postDataJSON();
        await json(route, { ok: true, key_recovered: true, native_allocation: true });
      },
      '/api/upload_file': async (route, url) => {
        uploads.push(url.searchParams.get('name'));
        await json(route, { ok: true });
      },
      '/api/download_new': route => route.fulfill({
        contentType: 'application/octet-stream', body: Buffer.from([2, 0]),
      }),
    });
    await openEncrypt(page);
    await page.evaluate(async ({ sfo, chives, keystone, payload }) => {
      const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
      const file = (name, data) => {
        const result = new File([decode(data)], name.split('/').pop());
        result._path = name;
        return result;
      };
      await encDrop([
        file('ff/chives.json', chives),
        file('ff/sce_sys/param.sfo', sfo),
        file('ff/sce_sys/keystone', keystone),
        file('ff/ue4savegame.dpx.sav', payload),
      ], 'ff', null);
    }, {
      sfo: makeSfo(format, width).toString('base64'),
      chives: Buffer.from(JSON.stringify(oldChives)).toString('base64'),
      keystone: Buffer.alloc(96).toString('base64'),
      payload: Buffer.alloc(2233).toString('base64'),
    });
    const downloaded = page.waitForEvent('download');
    await page.locator('#encryptSelection').getByRole('button', { name: 'Encrypt', exact: true }).click();
    expect((await downloaded).suggestedFilename()).toBe('sdimg_AchievementsSaveData.zip');
    expect(geometry.encrypted_name).toBe('sdimg_AchievementsSaveData');
    expect(geometry.pfs).toEqual({
      version: 2,
      block_size_bytes: 65536,
      block_count: 330,
      mode_raw: 13,
      backup_header_count: 1,
      fs_ext: 165,
    });
    expect(geometry.original_image_size_bytes).toBe(21626880);
    expect(uploads).toEqual(['sce_sys/param.sfo', 'sce_sys/keystone', 'ue4savegame.dpx.sav']);
    await expect(page.locator('#log')).toContainText('Recovered PFS geometry from param.sfo');
  });
}

test('folder encryption without encrypted_name keeps the legacy fallback', async ({ page }) => {
  let geometry = null;
  await openApp(page, {
    '/api/create_pfs': async route => {
      geometry = route.request().postDataJSON();
      await json(route, { ok: true, key_recovered: true, native_allocation: true });
    },
    '/api/download_new': route => route.fulfill({
      contentType: 'application/zip', body: Buffer.from([2, 0]),
    }),
  });
  await openEncrypt(page);
  await page.evaluate(async ({ sfo, chives, keystone }) => {
    const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
    const file = (name, data) => {
      const result = new File([decode(data)], name.split('/').pop());
      result._path = name;
      return result;
    };
    await encDrop([
      file('legacy_save/chives.json', chives),
      file('legacy_save/sce_sys/param.sfo', sfo),
      file('legacy_save/sce_sys/keystone', keystone),
    ], 'legacy_save', null);
  }, {
    sfo: makeSfo(0x0004, 8).toString('base64'),
    chives: Buffer.from(JSON.stringify({ ...oldChives, encrypted_name: undefined })).toString('base64'),
    keystone: Buffer.alloc(96).toString('base64'),
  });
  const downloaded = page.waitForEvent('download');
  await page.locator('#encryptSelection').getByRole('button', { name: 'Encrypt', exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe('legacy_save_enc.zip');
  expect(geometry.encrypted_name).toBeUndefined();
});

for (const outcome of ['failure', 'success']) {
  test(`import reports native ${outcome} without claiming a false success`, async ({ page }) => {
    const failure = 'Zero fs_ext does not match the source-bound physical-SFO profile; output withheld; output was not published or installed';
    await openApp(page, {
      '/api/import_encrypted': route => json(route, {
        ok: true, title_id: 'PPSA25642', dir_name: 'AchievementsSaveData',
        match: true, exists: false,
      }),
      '/api/import_finish': route => json(route, outcome === 'failure'
        ? { error: failure }
        : { ok: true, title_id: 'PPSA25642', dir_name: 'AchievementsSaveData', exists: false, warning: '' }),
    });
    await page.locator('nav .tab[data-tab="import"]').click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Browse File', exact: true }).click();
    await (await chooser).setFiles({
      name: 'sdimg_AchievementsSaveData_dec_enc', mimeType: 'application/octet-stream',
      buffer: Buffer.from([2, 0]),
    });
    if (outcome === 'failure') {
      await expect(page.locator('#log')).toContainText(failure);
      await expect(page.locator('#log')).toContainText('Import: 0 succeeded, 1 failed, 0 skipped');
      await expect(page.locator('#log')).not.toContainText('Import complete:');
    } else {
      await expect(page.locator('#log')).toContainText('Import complete: PPSA25642/AchievementsSaveData (new)');
    }
  });
}

test('decrypted folder import passes SFO geometry into PFS creation', async ({ page }) => {
  let geometry = null;
  const uploads = [];
  await openApp(page, {
    '/api/create_pfs': async route => {
      geometry = route.request().postDataJSON();
      await json(route, { ok: true, key_recovered: true, native_allocation: true });
    },
    '/api/upload_file': async (route, url) => {
      uploads.push(url.searchParams.get('name'));
      await json(route, { ok: true });
    },
    '/api/import_check': route => json(route, { exists: false }),
    '/api/import_finish': route => json(route, {
      ok: true, title_id: 'PPSA25642', dir_name: 'AchievementsSaveData', exists: false, warning: '',
    }),
  });
  await page.locator('nav .tab[data-tab="import"]').click();
  await page.evaluate(async ({ sfo, chives, keystone, payload }) => {
    const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
    const file = (name, data) => {
      const result = new File([decode(data)], name.split('/').pop());
      result._path = name;
      return result;
    };
    await importDrop([
      file('ff/chives.json', chives),
      file('ff/sce_sys/param.sfo', sfo),
      file('ff/sce_sys/keystone', keystone),
      file('ff/ue4savegame.dpx.sav', payload),
    ], 'ff', null);
  }, {
    sfo: makeSfo(0x0004, 8).toString('base64'),
    chives: Buffer.from(JSON.stringify(oldChives)).toString('base64'),
    keystone: Buffer.alloc(96).toString('base64'),
    payload: Buffer.alloc(2233).toString('base64'),
  });
  expect(geometry.pfs).toEqual({
    version: 2,
    block_size_bytes: 65536,
    block_count: 330,
    mode_raw: 13,
    backup_header_count: 1,
    fs_ext: 165,
  });
  expect(geometry.original_image_size_bytes).toBe(21626880);
  expect(uploads).toEqual(['sce_sys/param.sfo', 'sce_sys/keystone', 'ue4savegame.dpx.sav']);
  await expect(page.locator('#log')).toContainText('Import complete: PPSA25642/AchievementsSaveData (new)');
});

test('Drive backups use separate profile folders and reuse them', async ({ page }) => {
  const title = 'PPSA01234';
  const first = `20261204-143025_${title}_Игрок.One_auto_enc`;
  const second = `20261204-143025_${title}_Player_Two_auto_enc`;
  const repeat = `20261204-144125_${title}_Игрок.One_auto_enc`;
  const legacy = `20261204-142000_${title}_all_enc`;
  const filenames = [first, second, repeat, legacy];
  const profiles = ['Игрок.One', 'Player_Two', 'Игрок.One', ''];
  const queueIds = ['10000000', '10000001', '10000000'];
  const ids = filenames.map((filename, i) => profiles[i]
    ? filename.replace(profiles[i], queueIds[i]) + '@' + Buffer.from(profiles[i]).toString('hex')
    : filename);
  const manualName = `${title}_Игрок.One_all_enc.zip`;
  let manualProfile = '';
  const acknowledged = [];
  const folders = [];
  const uploads = [];
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Content-Range, X-Upload-Content-Type, X-Upload-Content-Length',
    'Access-Control-Expose-Headers': 'Location',
  };

  await page.route('https://www.googleapis.com/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const reply = (value, headers = {}) => route.fulfill({
      contentType: 'application/json', headers: { ...cors, ...headers }, json: value,
    });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.pathname === '/drive/v3/files' && req.method() === 'GET') {
      const query = url.searchParams.get('q');
      const [, parent, name] = /^'([^']+)' in parents and name = '([^']+)'/.exec(query);
      return reply({ files: folders.filter(f => f.parents[0] === parent && f.name === name) });
    }
    if (url.pathname === '/drive/v3/files') {
      const folder = { ...req.postDataJSON(), id: 'folder-' + (folders.length + 1) };
      folders.push(folder);
      return reply({ id: folder.id });
    }
    if (url.pathname === '/upload/drive/v3/files') {
      uploads.push(req.postDataJSON());
      return reply({}, { Location: 'https://www.googleapis.com/upload-session' });
    }
    return reply({ id: 'uploaded' });
  });

  await openApp(page, {
    '/api/settings/cloud': route => json(route, { config: {
      provider: 'ftp',
      backup_targets: { google_drive: { enabled: true } },
      google_drive: { mode: 'browser', folder_id: 'configured-folder' },
    } }),
    '/api/cloud/package_title': route => route.fulfill({
      contentType: 'application/zip',
      headers: manualProfile ? {
        'X-Garlic-Profile': encodeURIComponent(profiles[0]),
        'X-Garlic-Profile-Id': manualProfile,
        'Content-Disposition': `attachment; filename="manual.zip"; filename*=UTF-8''${encodeURIComponent(manualName)}`,
      } : {},
      body: storedZip([['PPSA01234/sdimg_SAVE', Buffer.from([2, 0])]]),
    }),
    '/api/cloud/queue': route => json(route, { queue: ids.map((id, i) => ({
      id, filename: filenames[i], profile_folder: profiles[i], title_id: profiles[i] ? title : '',
    })) }),
    '/api/cloud/queue_download': route => route.fulfill({
      contentType: 'application/zip',
      body: storedZip([['PPSA01234/sdimg_SAVE', Buffer.from([2, 0])]]),
    }),
    '/api/cloud/queue_done': (route, url) => {
      acknowledged.push(url.searchParams.get('id'));
      return json(route, { ok: true });
    },
  });
  await page.evaluate(async title => {
    driveAccessToken = async () => 'test-token';
    await drainDriveQueue(true);
  }, title);
  const manualBackup = () => page.evaluate(title => googleDriveBackup(
    '/api/cloud/package_title' + profileQuery({ id: title }), 'manual.zip', 'profile saves', title), title);
  await expect(manualBackup()).rejects.toThrow('did not confirm the selected profile');
  manualProfile = '10000001';
  await expect(manualBackup()).rejects.toThrow('did not confirm the selected profile');
  manualProfile = '18c60ea3';
  await manualBackup();


  expect(folders.map(f => [f.name, f.parents[0]])).toEqual([
    [title, 'configured-folder'],
    ['Игрок.One', 'folder-1'],
    ['Player_Two', 'folder-1'],
  ]);
  expect(uploads.map(f => [f.name, f.parents[0]])).toEqual([
    [first + '.zip', 'folder-2'],
    [second + '.zip', 'folder-3'],
    [repeat + '.zip', 'folder-2'],
    [legacy + '.zip', 'configured-folder'],
    [manualName, 'folder-2'],
  ]);
  expect(acknowledged).toEqual(ids);
});

test('browse and title operations use the selected console profile', async ({ page }) => {
  const title = 'PPSA01234';
  const first = '10000000', second = '10000001';
  const saves = [
    { uid: first, save_name: 'FIRST_SYSTEM' },
    { uid: second, save_name: 'SECOND_SYSTEM' },
    { uid: first, save_name: 'FIRST_USB', usb: true },
    { uid: second, save_name: 'SECOND_USB', usb: true },
    { uid: '', save_name: 'LEGACY_USB', usb: true },
  ].map(s => ({ title_id: title, type: 'ps5', title_name: 'Shared game', ...s }));
  const requests = [];
  let archiveProfile = second;
  let scopedServer = false;
  const record = (url) => requests.push([url.pathname, Object.fromEntries(url.searchParams)]);
  const success = (route, url) => {
    record(url);
    return json(route, { ok: true, copied: 1, deleted: 1, last_ok: true, profile_scoped_manual_backups: scopedServer, path: '/usb' });
  };
  const archive = (route, url) => {
    record(url);
    return route.fulfill({
      contentType: 'application/zip',
      headers: { 'X-Garlic-Profile-Id': archiveProfile },
      body: storedZip([[title + '/sdimg_SAVE', Buffer.from([2, 0])]]),
    });
  };
  await openApp(page, {
    '/api/users': route => json(route, { users: [
      { id: first, name: 'First' },
      { id: second, name: 'Second' },
    ] }),
    '/api/saves': route => json(route, { saves }),
    '/api/unmount': success,
    '/api/export_title': archive,
    '/api/export_title_dec': archive,
    '/api/dump_title_usb': success,
    '/api/dump_title_dec_usb': success,
    '/api/delete_title': success,
    '/api/import_usb_save': success,
    '/api/cloud/upload_title': success,
    '/api/cloud/status': success,
    '/api/settings/cloud': route => json(route, { config: { provider: 'ftp' } }),
  }, first);
  await expect(page.locator('#svs')).toContainText('FIRST_SYSTEM');
  await expect(page.locator('#svs')).not.toContainText('SECOND_SYSTEM');

  await page.evaluate(async ({ second }) => {
    mt = true;
    await selectUser(second);
  }, { second });
  await expect(page.locator('#svs')).toContainText('SECOND_SYSTEM');
  await expect(page.locator('#svs')).not.toContainText('FIRST_SYSTEM');
  const visibleUsb = await page.evaluate(() => S.filter(s => s.usb && saveVisibleForProfile(s, curUid))
    .map(s => s.save_name));
  expect(visibleUsb).toEqual(['SECOND_USB', 'LEGACY_USB']);

  archiveProfile = first;
  for (const decrypted of [false, true]) {
    await expect(page.evaluate(({ title, decrypted }) => bulkExportTitle(title, decrypted), { title, decrypted }))
      .rejects.toThrow('did not confirm the selected profile');
  }
  await expect(page.evaluate(({ title }) => startProfileCloudUpload('/api/cloud/upload_title', { id: title }, curUid), { title }))
    .rejects.toThrow('cannot confirm profile-scoped cloud backups');
  expect(requests.some(([route]) => route === '/api/cloud/upload_title')).toBe(false);
  requests.splice(1);
  scopedServer = true;
  archiveProfile = second;

  await page.evaluate(async ({ title }) => {
    showConfirmModal = async () => true;
    await bulkExportTitle(title, false);
    await bulkExportTitle(title, true);
    await dumpTitleUsb(title, 0, false);
    await dumpTitleUsb(title, 0, true);
    await bulkCloudBackupTitle(title);
    await importAllUsb(title);
    await deleteTitle(title, true);
    await deleteTitle(title);
  }, { title });

  expect(requests[0]).toEqual(['/api/unmount', {}]);
  expect(requests.filter(([route]) => route !== '/api/cloud/status').slice(1)).toEqual([
    ['/api/export_title', { id: title, uid: second }],
    ['/api/export_title_dec', { id: title, uid: second }],
    ['/api/dump_title_usb', { id: title, uid: second, usb: '0' }],
    ['/api/dump_title_dec_usb', { id: title, uid: second, usb: '0' }],
    ['/api/cloud/upload_title', { id: title, uid: second, mode: 'enc' }],
    ['/api/import_usb_save', { idx: '3', uid: second }],
    ['/api/import_usb_save', { idx: '4', uid: second }],
    ['/api/delete_title', { id: title, uid: second, source: 'usb' }],
    ['/api/delete_title', { id: title, uid: second }],
  ]);
});

test('all-profile browser backup downloads separate game and profile ZIPs', async ({ page }) => {
  const first = '10000000', second = '10000001', third = '10000002';
  const game = 'PPSA01234', ps4Game = 'CUSA01234';
  let saves = [];
  const exports = [];
  const downloads = [];
  await openApp(page, {
    '/api/users': route => json(route, { users: [
      { id: first, name: 'First' }, { id: second, name: 'Second' }, { id: third, name: 'Third' },
    ] }),
    '/api/saves': route => json(route, { saves }),
    '/api/export_title': (route, url) => {
      const { id, uid } = Object.fromEntries(url.searchParams);
      exports.push([id, uid]);
      return route.fulfill({
        contentType: 'application/zip',
        headers: {
          'X-Garlic-Profile-Id': id === game && uid === second ? first : uid,
          'Content-Disposition': 'attachment; filename="' + id + '_' + (uid === first ? 'First' : 'Second') + '.zip"',
        },
        body: storedZip([[id + '/SAME_SLOT', Buffer.from(uid)]]),
      });
    },
  }, first);
  await page.waitForFunction(() => document.getElementById('svs').textContent.includes('No PS5 saves'));
  await page.exposeFunction('recordProfileDownload', name => downloads.push(name));
  await page.evaluate(() => { dl = (_blob, name) => recordProfileDownload(name); });
  saves = [
    { title_id: game, uid: first, type: 'ps5', save_name: 'SAME_SLOT' },
    { title_id: game, uid: first, type: 'ps5', save_name: 'SECOND_SLOT' },
    { title_id: game, uid: second, type: 'ps5', save_name: 'SAME_SLOT' },
    { title_id: ps4Game, uid: second, type: 'ps4', save_name: 'sdimg_SLOT' },
    { title_id: 'PPSA00003', uid: third, usb: true, type: 'ps5' },
    { title_id: 'PPSA00004', uid: '', type: 'ps5' },
  ];

  await page.locator('#bulkAllProfiles').click();
  const dialog = page.getByRole('dialog', { name: 'Back Up All Profiles' });
  await expect(dialog).toContainText('All PS4 and PS5 console saves');
  await dialog.getByRole('button', { name: 'Download ZIPs' }).click();
  await expect(page.locator('#log')).toContainText('Backup finished: 2 succeeded, 1 failed');
  expect(exports).toEqual([[game, first], [game, second], [ps4Game, second]]);
  expect(downloads).toEqual([game + '_First.zip', ps4Game + '_Second.zip']);
  await expect(page.locator('#log')).toContainText('Second / ' + game + ' — Garlic did not confirm');
  await expect(page.locator('#curuser')).toHaveText('First');
});

test('all-profile Cloud backs up either the chosen game or the entire console without a browser profile', async ({ page }) => {
  const first = '10000000', second = '10000001';
  const game = 'PPSA01234', otherGame = 'PPSA05678';
  const uploads = [];
  let running = false, reportRunning = false;
  const saves = [{ title_id: game, uid: first, type: 'ps5', save_name: 'SAME_SLOT' }];
  const payloadSaves = [...saves,
    { title_id: game, uid: second },
    { title_id: otherGame, uid: second },
  ];
  const archived = [];
  await openApp(page, {
    '/api/users': route => json(route, { users: [{ id: first, name: 'First' }, { id: second, name: 'Second' }] }),
    '/api/saves': route => json(route, { saves }),
    '/api/cloud/status': route => {
      if (running && reportRunning) {
        reportRunning = false;
        return json(route, { running: true });
      }
      running = false;
      return json(route, {
        profile_scoped_manual_backups: true, all_profile_title_backups: true, last_ok: true,
        last_remote: archived.length + '/' + archived.length + ' archives saved',
      });
    },
    '/api/settings/cloud': route => json(route, { config: { provider: 'ftp' } }),
    '/api/cloud/upload_title': (route, url) => {
      expect(running).toBe(false);
      running = reportRunning = true;
      const params = Object.fromEntries(url.searchParams);
      uploads.push(params);
      archived.splice(0, archived.length, ...payloadSaves
        .filter(save => !params.id || params.id === save.title_id)
        .map(save => [save.title_id, save.uid]));
      return json(route, { ok: true });
    },
  }, first);

  await page.locator('#svs .title-dots').click();
  await page.locator('#ctxmenu').getByText('Back Up All Profiles', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Back Up All Profiles' });
  await expect(dialog).toContainText('This game’s console saves');
  await dialog.getByRole('button', { name: 'Cloud' }).click();
  await expect(page.locator('#log')).toContainText('2/2 archives saved', { timeout: 10000 });
  expect(archived).toEqual([[game, first], [game, second]]);
  await page.locator('#bulkAllProfiles').click();
  await dialog.getByRole('button', { name: 'Cloud' }).click();
  await expect(page.locator('#log')).toContainText('3/3 archives saved', { timeout: 10000 });
  expect(uploads).toEqual([{ id: game, profiles: 'all', mode: 'enc' }, { profiles: 'all', mode: 'enc' }]);
  expect(archived).toEqual([[game, first], [game, second], [otherGame, second]]);
  await expect(page.locator('#curuser')).toHaveText('First');
});

test.describe('mobile layout', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('save list, profiles and backup options remain accessible by touch', async ({ page }) => {
    const first = '10000000', second = '10000001';
    const saves = [
      { title_id: 'PPSA01234', title_name: 'Длинное название игры на узком экране', uid: first, type: 'ps5', save_name: 'FIRST_SLOT' },
      { title_id: 'CUSA01234', title_name: 'PS4 game', uid: first, type: 'ps4', save_name: 'PS4_SLOT' },
      { title_id: 'PPSA05678', title_name: 'Another profile’s game', uid: second, type: 'ps5', save_name: 'SECOND_SLOT' },
    ];
    const mounts = [];
    let unmounts = 0;
    await openApp(page, {
      '/api/users': route => json(route, { users: [
        { id: first, name: 'FirstPlayer' }, { id: second, name: 'Игрок с длинным ником' },
      ] }),
      '/api/saves': route => json(route, { saves }),
      '/api/mount': (route, url) => {
        mounts.push(Object.fromEntries(url.searchParams));
        return json(route, {
          title_id: saves[0].title_id, save_title: saves[0].title_name,
          files: [{ name: 'very_long_filename_that_wraps_on_narrow_displays.dat', size: 12 }],
        });
      },
      '/api/unmount': route => {
        unmounts++;
        return json(route, { ok: true });
      },
    }, first);
    await expect(page.getByText('FIRST_SLOT', { exact: true })).toBeVisible();
    await expect(page.locator('.main .right')).toBeHidden();
    await page.locator('#mobileBulkButton').tap();
    await expect(page.locator('#bulkAllProfiles')).toBeVisible();
    await expect(page.locator('#bulkDumpAll')).toBeVisible();
    await page.locator('#svs .bulk-check').tap({ position: { x: 4, y: 22 } });
    await expect(page.getByRole('checkbox', { name: 'Select PPSA01234 for backup' })).toBeChecked();
    expect(mounts).toEqual([]);
    await page.locator('#bulkAllProfiles').tap();
    const dialog = page.getByRole('dialog', { name: 'Back Up All Profiles' });
    await expect(dialog.getByRole('button', { name: 'Cloud' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).tap();
    await page.locator('#mobileBulkButton').tap();
    await expect(page.locator('#bulkBar')).toBeHidden();

    await page.locator('#svs .title-dots').tap();
    const menu = page.locator('#ctxmenu');
    await expect(menu.getByText('Cloud Backup All', { exact: true })).toBeVisible();
    const rect = await menu.boundingBox();
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(390);
    await page.keyboard.press('Escape');

    await page.getByText('FIRST_SLOT', { exact: true }).tap();
    await expect(page.locator('#drawer')).toBeHidden();
    await expect(page.getByText('very_long_filename_that_wraps_on_narrow_displays.dat', { exact: false })).toBeVisible();
    expect(mounts).toEqual([{ idx: '0', uid: first }]);
    await page.locator('#mobileOptionsButton').tap();
    await expect(page.locator('#optsmenu').getByText('Dump to USB', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.locator('.mobile-back').tap();
    await expect(page.getByText('FIRST_SLOT', { exact: true })).toBeVisible();
    await page.locator('#ptab4').tap();
    await expect(page.getByText('PS4_SLOT', { exact: true })).toBeVisible();
    expect(unmounts).toBe(1);
    await page.locator('#ptab5').tap();
    await page.locator('#userButton').tap();
    await page.locator('#userdd').getByRole('button', { name: 'Игрок с длинным ником' }).tap();
    await expect(page.getByText('SECOND_SLOT', { exact: true })).toBeVisible();
    await expect(page.getByText('FIRST_SLOT', { exact: true })).toBeHidden();
  });

  test('navigation, settings and terminal fit a narrow phone and landscape layout', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await openApp(page, {
      '/api/settings/cloud': route => json(route, { config: { provider: 'ftp' } }),
    });
    const mobileNav = page.getByRole('navigation', { name: 'Mobile navigation' });
    await expect(mobileNav).toBeVisible();
    await mobileNav.getByRole('button', { name: 'Import', exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Browse File', exact: true })).toBeVisible();
    await mobileNav.getByRole('button', { name: 'More', exact: true }).tap();
    await page.locator('#mobmenu').getByRole('button', { name: 'Encrypt', exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Browse ZIP', exact: true })).toBeVisible();
    await mobileNav.getByRole('button', { name: 'Settings', exact: true }).tap();
    await expect(page.locator('#setFtpHost')).toBeVisible();
    await expect(page.locator('#setFtpHost')).toHaveCSS('font-size', '16px');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    expect(await page.locator('#ct').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

    await expect(page.locator('#log')).toBeHidden();
    await page.locator('#mobileLogButton').tap();
    await expect(page.locator('#log')).toBeVisible();
    await page.locator('#mobileLogButton').tap();
    await mobileNav.getByRole('button', { name: 'Saves', exact: true }).tap();
    await page.setViewportSize({ width: 667, height: 375 });
    await page.locator('#mobileBulkButton').tap();
    await expect(page.locator('#bulkAllProfiles')).toBeVisible();
    const list = await page.locator('#svs').boundingBox();
    expect(list.height).toBeGreaterThan(40);
  });
});

for (const count of [1, 2]) {
  test(`decrypted ZIP import processes ${count} save folder${count === 1 ? '' : 's'}`, async ({ page }) => {
    const geometries = [];
    const finished = [];
    const uploads = [];
    let encryptedUploads = 0;
    await openApp(page, {
      '/api/transfer_begin': route => json(route, { ok: true, id: '0123456789abcdef' }),
      '/api/transfer_end': route => json(route, { ok: true }),
      '/api/create_pfs': async route => {
        geometries.push(route.request().postDataJSON());
        await json(route, { ok: true, key_recovered: true, native_allocation: true });
      },
      '/api/upload_file': (route, url) => {
        uploads.push(url.searchParams.get('name'));
        return json(route, { ok: true });
      },
      '/api/import_check': route => json(route, { exists: false }),
      '/api/import_finish': async route => {
        finished.push(route.request().url());
        await json(route, { ok: true, title_id: 'PPSA25642', dir_name: 'AchievementsSaveData', exists: false, warning: '' });
      },
      '/api/import_encrypted': async route => {
        encryptedUploads++;
        await json(route, { error: 'decrypted ZIP must not use the encrypted-image endpoint' });
      },
    });
    const entries = [];
    for (let i = 0; i < count; i++) {
      entries.push(
        [`sdimg_SAVE${i}/chives.json`, JSON.stringify(oldChives)],
        [`sdimg_SAVE${i}/chives.dat`, Buffer.from(`inner metadata ${i}`)],
        [`sdimg_SAVE${i}/sce_sys/param.sfo`, makeSfo(0x0004, 8)],
        [`sdimg_SAVE${i}/sce_sys/keystone`, Buffer.alloc(96)],
        [`sdimg_SAVE${i}/SARC0000`, Buffer.alloc(2233, i + 1)],
      );
    }
    await page.evaluate(async ({ zip, name }) => {
      await importEncrypted([new File([new Uint8Array(zip)], name, {type: 'application/zip'})]);
    }, {zip: Array.from(storedZip(entries)), name: 'V2.1 PPSA38500.zip'});
    expect(geometries).toHaveLength(count);
    expect(finished).toHaveLength(count);
    expect(finished.every(url => new URL(url).searchParams.get("uid") === "18c60ea3")).toBe(true);
    expect(uploads.filter(name => name === 'chives.dat')).toHaveLength(count);
    expect(encryptedUploads).toBe(0);
    if (count === 1) await expect(page.locator('#log')).toContainText('Import complete: PPSA25642/AchievementsSaveData (new)');
    else await expect(page.locator('#log')).toContainText(`Import: ${count} succeeded, 0 failed, 0 skipped`);
  });
}

test('legacy encrypted multi-save ZIP imports each raw PS5 image into selected profile separately', async ({ page }) => {
  const imported = [];
  let decryptedCreateCalls = 0;
  await openApp(page, {
    '/api/transfer_begin': route => json(route, { ok: true, id: '0123456789abcdef' }),
    '/api/transfer_end': route => json(route, { ok: true }),
    '/api/import_encrypted': async route => {
      imported.push(route.request().url());
      await json(route, { ok: true, title_id: 'PPSA38500', dir_name: 'SARC0000', match: true, exists: false });
    },
    '/api/import_finish': route => json(route, {
      ok: true, title_id: 'PPSA38500', dir_name: 'SARC0000', exists: false, warning: '',
    }),
    '/api/create_pfs': async route => {
      decryptedCreateCalls++;
      await json(route, { ok: true });
    },
  });
  await page.evaluate(async zip => {
    await importEncrypted([new File([new Uint8Array(zip)], 'Grand_Theft_Auto_VI_PPSA38500_enc.zip', {type: 'application/zip'})]);
  }, Array.from(storedZip([
    ['sdimg_SAVEDATASARC0000', Buffer.alloc(128, 2)],
    ['sdimg_SAVEDATASARC0001', Buffer.concat([Buffer.from([2]), Buffer.alloc(255, 3)])],
    ['sdimg_sce_sdmemory', Buffer.concat([Buffer.from([2]), Buffer.alloc(511, 4)])],
  ], true)));
  expect(imported).toHaveLength(3);
  expect(imported.every(url => new URL(url).searchParams.get("uid") === "18c60ea3")).toBe(true);
  expect(decryptedCreateCalls).toBe(0);
  await expect(page.locator('#log')).toContainText('Import: 3 succeeded, 0 failed, 0 skipped');
});

test('automatic backup supports encrypted, decrypted and both formats', async ({ page }) => {
  const config = {
    enabled: false,
    provider: 'ftp',
    ftp: {},
    auto_backup: { enabled: true, poll_seconds: 5, settle_seconds: 15, decrypted: false },
    backup_targets: { local: { enabled: true, path: '/data/garlic/backups' } },
    google_drive: {},
  };
  let saved = null;
  await openApp(page, {
    '/api/settings/cloud': async route => {
      if (route.request().method() === 'POST') {
        saved = route.request().postDataJSON();
        config.auto_backup.decrypted = saved.auto_backup.decrypted;
        config.auto_backup.both = saved.auto_backup.both;
        return json(route, { ok: true });
      }
      return json(route, { config });
    },
  });
  await page.locator('nav .tab[data-tab="settings"]').click();
  const toggle = page.locator('#setAutoFormat');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveValue('enc');
  await toggle.selectOption('dec');
  await page.getByRole('button', { name: 'Save Settings', exact: true }).click();
  await expect.poll(() => saved && saved.auto_backup.decrypted).toBe(true);
  await expect(toggle).toHaveValue('dec');
  await toggle.selectOption('both');
  await page.getByRole('button', { name: 'Save Settings', exact: true }).click();
  await expect.poll(() => saved && saved.auto_backup.both).toBe(true);
  await expect.poll(() => saved && saved.auto_backup.decrypted).toBe(false);
  await expect(toggle).toHaveValue('both');
  await toggle.selectOption('enc');
  await page.getByRole('button', { name: 'Save Settings', exact: true }).click();
  await expect.poll(() => saved && saved.auto_backup.both).toBe(false);
  await expect(toggle).toHaveValue('enc');
});

test('ZIP import rejects CRC corruption before any native upload', async ({page}) => {
  let imported = 0;
  await openApp(page, {'/api/import_encrypted': route => {
    imported++;
    return json(route, {ok: true, match: true});
  }});
  const archive = storedZip([['PPSA01234/sdimg_SAVE', Buffer.from([2, 0, 0, 0])]], true);
  archive[30 + Buffer.byteLength('PPSA01234/sdimg_SAVE') + 1] ^= 0xff;
  await page.evaluate(async data => {
    await importEncrypted([new File([new Uint8Array(data)], 'corrupt.zip')]);
  }, Array.from(archive));
  expect(imported).toBe(0);
  await expect(page.locator('#log')).toContainText('Invalid or unsupported ZIP');
});

test('ZIP import matches PS4 key by path and retains selected profile', async ({page}) => {
  const calls = [];
  await openApp(page, {
    '/api/upload_key': route => { calls.push('key'); return json(route, {ok:true}); },
    '/api/import_encrypted': (route, url) => {
      calls.push(url.searchParams.get('uid') + ':' + url.searchParams.get('ps4'));
      return json(route, {ok:true, match:true, exists:false, title_id:'CUSA01234', dir_name:'SLOT'});
    },
    '/api/import_finish': route => json(route, {ok:true, title_id:'CUSA01234', dir_name:'SLOT', exists:false}),
  });
  await page.evaluate(async data => {
    await importEncrypted([new File([new Uint8Array(data)], 'ps4.zip')]);
  }, Array.from(storedZip([['CUSA01234/SLOT.bin', Buffer.alloc(96)], ['CUSA01234/sdimg_SLOT', Buffer.from([1, 0])]])));
  expect(calls).toEqual(['key', '18c60ea3:1']);
});

test('Russian and German translations and all language options are available', async ({page}) => {
  await openApp(page);
  await page.locator('nav .tab[data-tab="settings"]').click();
  await expect(page.locator('#setLanguage option')).toHaveCount(17);
  await page.locator('#setLanguage').selectOption('ru');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  expect(await page.evaluate(() => t('settings.format_both', 'fallback'))).not.toBe('fallback');
  await page.locator('#setLanguage').selectOption('de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  expect(await page.evaluate(() => t('settings.format_both', 'fallback'))).not.toBe('fallback');
});

test('local region confirmation preserves sidecar fields and original input', async ({page}) => {
  await openApp(page);
  await page.evaluate(() => {
    const original = {schema_version:1,platform:'PS5',title_id:'PPSA11111',encrypted_name:'slotA',pfs:{custom:42},extra:'preserved'};
    const f = new File([JSON.stringify(original)],'chives.json'); f._path='slot/chives.json';
    window.regionResult = readChives([f],'PPSA25642',false,true).then(async r=>({info:r.info,original:JSON.parse(await f.text()),corrected:JSON.parse(await r.corrected.text())}));
  });
  await expect(page.locator('#confirmModal')).toContainText('PPSA11111');
  await expect(page.locator('#confirmModal')).toContainText('PPSA25642');
  const download=page.waitForEvent('download');
  await page.getByText('Download corrected chives.json',{exact:true}).click();
  expect((await download).suggestedFilename()).toBe('chives.json');
  await page.locator('#cmYes').click();
  const result=await page.evaluate(()=>window.regionResult);
  expect(result.original.title_id).toBe('PPSA11111');
  expect(result.info).toEqual({...result.original,title_id:'PPSA25642'});
  expect(result.corrected).toEqual(result.info);
});
test('region mismatch cancellation rejects without upload', async ({page}) => {
  await openApp(page);
  await page.evaluate(() => {
    const f=new File([JSON.stringify({schema_version:1,platform:'PS5',title_id:'PPSA11111'})],'chives.json');
    f._path='slot/chives.json';
    window.regionResult=readChives([f],'PPSA25642',false,true).then(()=>false,e=>e.message);
  });
  await page.locator('#cmNo').click();
  expect(await page.evaluate(()=>window.regionResult)).toContain('does not match');
});
test('matching region skips prompt and online validation remains strict', async ({page}) => {
  await openApp(page);
  const result=await page.evaluate(async () => {
    const f=new File([JSON.stringify({schema_version:1,platform:'PS5',title_id:'PPSA11111'})],'chives.json');
    f._path='slot/chives.json';
    const match=await readChives([f],'PPSA11111',false,true);
    const strict=await readChives([f],'PPSA25642',false,false).then(()=>false,e=>e.message);
    return {match:match.info.title_id,corrected:!!match.corrected,strict};
  });
  expect(result).toEqual({match:'PPSA11111',corrected:false,strict:'chives.json title_id does not match param.sfo'});
  await expect(page.locator('#confirmModal')).toHaveCount(0);
});
test('local ZIP region repair replaces metadata only in the corrected archive', async ({page}) => {
  await openApp(page);
  const original={...oldChives,title_id:'PPSA11111',extra:'test'};
  const archive=storedZip([['slot/sce_sys/param.sfo',makeSfo(0x0004,8)],['chives.json',Buffer.from(JSON.stringify(original))],['slot/save.bin',Buffer.from([1,2,3])]]);
  await page.evaluate(bytes=>{
    const f=new File([new Uint8Array(bytes)],'slot.zip');
    window.regionResult=prepareEncryptArchives([f]).then(async result=>{
      const unpacked=await extractOnlineZip(result[0].imgFile,true);
      const old=await extractOnlineZip(f,true);
      return {newSide:JSON.parse(await unpacked.find(f=>f.name==='chives.json').text()),oldSide:JSON.parse(await old.find(f=>f.name==='chives.json').text()),payload:Array.from(new Uint8Array(await unpacked.find(f=>f.name==='save.bin').arrayBuffer()))};
    });
  },Array.from(archive));
  await page.locator('#cmYes').click();
  const result=await page.evaluate(()=>window.regionResult);
  expect(result.oldSide).toEqual(original);
  expect(result.newSide).toEqual({...original,title_id:'PPSA25642'});
  expect(result.payload).toEqual([1,2,3]);
});
test('multi-slot archives keep separate metadata for each slot', async ({page})=>{
  await openApp(page);
  const archive=storedZip(['a','b'].flatMap(slot=>[[slot+'/sce_sys/param.sfo',makeSfo(0x0004,8)],[slot+'/chives.json',Buffer.from(JSON.stringify({...oldChives,title_id:'PPSA11111',encrypted_name:slot}))]]));
  await page.evaluate(bytes=>{
    window.regionResult=prepareEncryptArchives([new File([new Uint8Array(bytes)],'multi.zip')]).then(async saves=>{
      const results=[];
      for(const save of saves) {
        const r=await readChives(save.files,'PPSA25642',false,true);
        results.push(r.info);
      }
      return results;
    });
  },Array.from(archive));
  await page.locator('#cmYes').click();
  await page.locator('#cmYes').click();
  const infos=await page.evaluate(()=>window.regionResult);
  expect(infos.map(x=>[x.title_id,x.encrypted_name])).toEqual([['PPSA25642','a'],['PPSA25642','b']]);
});

test('search filters within selected profile and bulk selection without reducing Dump All', async ({page})=>{
  const saves=[
    {uid:'18c60ea3',title_id:'PPSA11111',title_name:'Forest game',save_name:'Slot1',type:'ps5'},
    {uid:'18c60ea3',title_id:'PPSA22222',title_name:'Space game',save_name:'Slot2',type:'ps5'},
    {uid:'00000002',title_id:'PPSA33333',title_name:'Forest other',save_name:'Slot3',type:'ps5'},
  ];
  await openApp(page,{'/api/saves':route=>json(route,{saves})});
  await expect(page.locator('#svs')).toContainText('Forest game');
  await page.locator('#saveSearch').fill('PPSA22222');
  await expect(page.locator('#svs')).toContainText('Space game');
  await expect(page.locator('#svs')).not.toContainText('Forest game');
  await page.locator('#bulkSelectAll').check();
  expect(await page.evaluate(()=>[visibleBulkTitles(),visibleBulkTitles(true)])).toEqual([['PPSA22222'],['PPSA11111','PPSA22222']]);
  await page.locator('#saveSearch').fill('Forest');
  await expect(page.locator('#svs')).toContainText('Forest game');
  await expect(page.locator('#svs')).not.toContainText('Forest other');
  await expect(page.locator('#bulkSelectAll')).not.toBeChecked();
});
test('mounted folder upload preserves relative file paths', async ({page})=>{
  const names=[];
  await openApp(page,{
    '/api/file_exists':route=>json(route,{exists:false}),
    '/api/upload_file':(route,url)=>{names.push(url.searchParams.get('name'));return json(route,{ok:true});},
    '/api/files':route=>json(route,{files:[]}),
  });
  await page.evaluate(async()=>{
    tab='browse';mt=true;
    const f=new File(['a'],'file.bin'); f._path='folder/sub/file.bin';
    await handleBrw([f]);
  });
  expect(names).toEqual(['folder/sub/file.bin']);
});

test('direct Drive uses the console request, not the browser uploader', async ({page}) => {
  const calls = [];
  await openApp(page, {
    '/api/cloud/status': route => json(route, {profile_scoped_manual_backups:true, all_profile_title_backups:true}),
    '/api/cloud/upload_title': (route, url) => {
      calls.push({uid:url.searchParams.get('uid'), all:url.searchParams.get('profiles'), method:route.request().method(), local:route.request().headers()['x-garlic-local']});
      return json(route, {ok:true});
    },
    '/api/cloud/google/test': route => {
      calls.push({test:true,method:route.request().method(),local:route.request().headers()['x-garlic-local']});
      return json(route, {ok:true,message:'Direct test successful'});
    },
    '/api/settings/cloud': route => json(route, {config:{enabled:true,provider:'google_drive',google_drive:{mode:'direct',auth_mode:'oauth_refresh'},backup_targets:{google_drive:{enabled:true}}}}),
    '/api/cloud/garlicsaves/list': route => json(route, {connected:false})
  });
  const result = await page.evaluate(async () => {
    const cfg = {backup_targets:{google_drive:{enabled:true}},google_drive:{mode:'direct'}};
    await startProfileCloudUpload('/api/cloud/upload_title',{id:'PPSA12345'},curUid);
    await startProfileCloudUpload('/api/cloud/upload_title',{id:'PPSA12345',profiles:'all'});
    return [hasPs5BackupTargets(cfg), browserDriveBackupEnabled(cfg),hasPs5BackupTargets({backup_targets:{garlicsaves:{enabled:true}}})];
  });
  expect(result).toEqual([true,false,true]);
  await page.locator('nav .tab[data-tab="settings"]').click();
  await expect(page.locator('#setDriveMode')).toHaveValue('direct');
  await page.evaluate(() => testDriveAccess());
  expect(calls).toEqual([
    {uid:'18c60ea3',all:null,method:'POST',local:'1'},
    {uid:null,all:'all',method:'POST',local:'1'},
    {test:true,method:'POST',local:'1'}
  ]);
});

test('GarlicSaves lists only selected profile archives and strict title validation', async ({page}) => {
  const requests = [];
  await openApp(page, {
    '/api/cloud/garlicsaves/list': (route,url) => {
      requests.push([url.searchParams.get('uid'),route.request().method(),route.request().headers()['x-garlic-local']]);
      return json(route,{connected:true,backups:[
        {id:'a',state:'ready',name:'PPSA12345_Alice~18c60ea3.zip',title_id:'PPSA12345',size_bytes:10,created_at:'2026-12-31'},
        {id:'b',state:'ready',name:'PPSA12345_Bob~28c60ea3.zip',title_id:'PPSA12345',size_bytes:10,created_at:'2026-12-31'},
        {id:'c',state:'ready',name:'legacy.zip',title_id:'PPSA12345',size_bytes:10,created_at:'2026-12-31'}
      ]});
    },
    '/api/cloud/garlicsaves/dbcatalog': route => json(route,{connected:false})
  });
  await page.locator('nav .tab[data-tab="import"]').click();
  await page.getByRole('button',{name:'GarlicSaves Cloud',exact:true}).click();
  await expect(page.locator('#garlicRestore')).toContainText('Alice');
  await expect(page.locator('#garlicRestore')).not.toContainText('Bob');
  await expect(page.locator('#garlicRestore')).not.toContainText('legacy.zip');
  expect(requests).toEqual([['18c60ea3','POST','1']]);
  const zip = storedZip([['PPSA12345/sdimg_slot',Buffer.from([2,0,0,0])]]);
  const valid = await page.evaluate(async bytes => (await garlicSlots(new Blob([new Uint8Array(bytes)]),'PPSA12345')).length,Array.from(zip));
  expect(valid).toBe(1);
  await expect(page.evaluate(async bytes => garlicSlots(new Blob([new Uint8Array(bytes)]),'PPSA54321'),Array.from(zip))).rejects.toThrow();
  await page.locator('nav .tab[data-tab="online"]').click();
  await page.getByRole('button',{name:'GarlicSaves Save DB',exact:true}).click();
  await expect(page.locator('#dbConnect')).toBeVisible();
});

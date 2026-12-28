'use strict';
const $ = id => document.getElementById(id);
const names = {coap: 'CoAP', http: 'HTTP', plain_coap: 'Plain CoAP'};
const issues = 'https://github.com/silvanbal6/homebridge-philips-air-purifier/issues/new?';
let config;
let items = []; // {device, savedIndex, ...parts of its card}
let changed = false;
let nextId = 0;

// Text always goes in as text, never as HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

const protocolOf = d => d.protocol === 'plain_coap' || d.protocol === 'coap' ? d.protocol : 'http';

// The same rules as label() and deviceAddress() in the plugin, which refuses the whole list otherwise.
const badText = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const octet = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const ipv4 = new RegExp(`^${octet}\\.${octet}\\.${octet}\\.${octet}$`);
const bytes = text => new TextEncoder().encode(text).length;

function problems({device: d}) {
  const others = items.map(i => i.device).filter(o => o !== d);
  const [, a, b] = ipv4.exec(d.ip ?? '') ?? [];
  const validIp = a > 0 && a < 224 && !(a === '169' && b === '254');
  const name = d.name?.trim();
  return {
    name: !name ? 'Enter a name.' : bytes(name) > 64 ? 'This name is too long.' : badText.test(d.name) ? 'This name has hidden characters.' : '',
    ip: !validIp ? 'Enter an address like 192.168.1.55.' : others.some(o => o.ip === d.ip) ? 'Another purifier uses this address.' : '',
    id: !d.id ? '' : !/^[\w-]{1,64}$/.test(d.id) ? 'Use only letters, numbers, - and _.'
      : others.some(o => o.id === d.id) ? 'Another purifier uses this ID.' : ''
  };
}

const valid = () => items.every(item => Object.values(problems(item)).every(p => !p));

async function update() {
  changed = true;
  for (const item of items) item.refresh();
  config.devices = items.map(i => i.device);
  if (!valid()) return homebridge.disableSaveButton();
  homebridge.enableSaveButton();
  await homebridge.updatePluginConfig([config]);
}

async function save() {
  const saving = items;
  changed = false; // An edit during the save sets this again.
  try {
    await homebridge.updatePluginConfig([config]);
    await homebridge.savePluginConfig();
  } catch (error) {
    changed = true;
    throw error;
  }
  saving.forEach((item, index) => { item.savedIndex = index; });
  for (const item of items) item.refresh();
  homebridge.toast.success('Restart Homebridge to use the new settings.', 'Settings saved');
}

function textField(item, key, label, props) {
  const input = el('input', {type: 'text', value: item.device[key] ?? '', autocomplete: 'off', spellcheck: false, ...props});
  const error = el('div', {className: 'error', id: 'error-' + nextId++, hidden: true});
  input.setAttribute('aria-describedby', error.id);
  let touched = !!input.value;
  const check = () => {
    const problem = problems(item)[key];
    error.textContent = problem;
    error.hidden = !touched || !problem;
    input.setAttribute('aria-invalid', String(!error.hidden));
  };
  input.oninput = () => {
    const value = key === 'name' ? input.value : input.value.trim();
    if (value) item.device[key] = value;
    else delete item.device[key];
    update();
  };
  input.onblur = () => { touched = true; check(); };
  item.checks.push(check);
  return {input, node: el('label', {className: 'field'}, el('span', {textContent: label}), input, error), error};
}

function toggle(item, key, title, fallback = false) {
  const input = el('input', {type: 'checkbox', className: 'switch', role: 'switch', checked: item.device[key] ?? fallback});
  input.onchange = () => { item.device[key] = input.checked; update(); };
  return el('label', {className: 'option'}, el('b', {textContent: title}), input);
}

// Empty means the default. Anything else is kept within the limits of the field.
function numberInput(input, target, key) {
  input.value = target[key] ?? '';
  input.onchange = () => {
    const min = Number(input.min);
    if (input.value === '') delete target[key];
    else input.value = target[key] = Math.min(input.max, Math.max(min, Math.round(input.value) || min));
    update();
  };
  return input;
}

function expands(button, content, open = false) {
  const show = open => {
    content.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  };
  button.onclick = () => show(content.hidden);
  show(open);
}

function disclosure(title, content) {
  const button = el('button', {type: 'button', className: 'more'}, title, el('span', {className: 'chevron'}));
  expands(button, content);
  return [button, content];
}

const pairs = (className, list) => el('dl', {className}, ...list.filter(([, v]) => v != null && v !== '')
  .map(([k, v]) => el('div', {}, el('dt', {textContent: k}), el('dd', {textContent: v}))));

// Opens a filled-in form. Nothing is sent until someone posts it there.
const form = (text, answers) => el('a', {href: issues + new URLSearchParams(Object.entries(answers).filter(([, v]) => v)),
  target: '_blank', rel: 'noopener', className: 'link', textContent: text});

function connection(item) {
  const group = 'protocol-' + nextId++;
  const inputs = Object.entries(names).map(([value, title]) => {
    const input = el('input', {type: 'radio', name: group, value, checked: protocolOf(item.device) === value});
    input.onchange = () => { item.device.protocol = value; update(); };
    return el('label', {}, input, el('span', {textContent: title}));
  });
  return el('div', {className: 'field connection'}, el('span', {textContent: 'Connection'}),
    el('div', {className: 'segments', role: 'radiogroup', 'aria-label': 'Connection'}, ...inputs));
}

function tester(item) {
  const button = el('button', {type: 'button', className: 'primary'});
  const hint = el('small');
  const result = el('div', {className: 'result', hidden: true, 'aria-live': 'polite'});
  const report = el('div', {className: 'report', hidden: true});
  const reportButton = el('button', {type: 'button', className: 'link'});

  // The server only talks to saved purifiers, so save changes first.
  async function ask(path, show) {
    item.busy = true;
    item.refresh();
    result.hidden = report.hidden = true;
    hint.textContent = 'Checking…';
    try {
      if (changed) await save();
      const answer = await homebridge.request(path, {index: item.savedIndex});
      if (answer.error) result.replaceChildren(el('p', {textContent: answer.error}));
      else show(answer);
      result.hidden = !answer.error && path === '/report';
    } catch {
      result.replaceChildren(el('p', {textContent: 'The check failed. Reopen the settings and try again.'}));
      result.hidden = false;
    }
    hint.textContent = '';
    item.busy = false;
    item.refresh();
  }

  button.onclick = () => ask('/check', s => {
    result.replaceChildren(pairs('values', [['Model', s.model], ['Power', s.power ? 'On' : 'Off'],
      ['PM2.5', s.pm25 != null ? s.pm25 + ' µg/m³' : null], ['Allergen index', s.index],
      ['Humidity', s.humidity != null ? s.humidity + '%' : null], ['Response', s.ms + ' ms']]));
    if (s.readOnly) result.append(el('p', {textContent: 'Not supported yet. Readings only.'}));
    else if (s.model) {
      result.append(el('p', {}, 'Does everything work? ', form('Confirm this model', {template: 'works.yml', title: s.model + ' works',
        model: s.model, firmware: s.firmware, connection: names[s.protocol], version: s.version})));
    }
    if (s.protocol !== protocolOf(item.device)) {
      const use = el('button', {type: 'button', className: 'link', textContent: 'Use ' + names[s.protocol]});
      use.onclick = () => {
        item.card.querySelector('input[value=' + s.protocol + ']').checked = true;
        item.device.protocol = s.protocol;
        use.parentNode.replaceChildren('Now uses ' + names[s.protocol] + '. Save to keep it.');
        update();
      };
      result.append(el('p', {}, 'Found on ' + names[s.protocol] + '. ', use));
    }
  });

  reportButton.onclick = () => ask('/report', s => {
    const text = el('textarea', {readOnly: true, value: s.report, 'aria-label': 'Model report'});
    const copy = el('button', {type: 'button', className: 'link', textContent: 'Copy report'});
    copy.onclick = () => {
      text.select();
      copy.textContent = document.execCommand('copy') ? 'Copied' : 'Press Ctrl+C or Cmd+C';
    };
    report.replaceChildren(el('p', {textContent: 'Names, addresses, serial numbers and keys are hidden.'}), text,
      el('div', {className: 'choices'}, copy, form('Post on GitHub', {template: 'problem.yml'})));
    report.hidden = false;
  });

  const refresh = () => {
    const ready = valid();
    button.textContent = changed ? 'Save and test' : 'Test connection';
    button.disabled = item.busy || !ready;
    reportButton.textContent = changed ? 'Save and create model report' : 'Create model report';
    reportButton.disabled = item.busy || !ready;
  };
  return {node: el('div', {}, el('div', {className: 'test'}, button, hint), result), reportButton, report, refresh};
}

function ago(iso) {
  const minutes = Math.round((Date.now() - new Date(iso)) / 60000);
  return minutes < 1 ? 'just now' : minutes < 60 ? minutes + ' min ago' : new Date(iso).toLocaleString();
}

function addItem(device, savedIndex, open) {
  const item = {device, savedIndex, checks: [], busy: false};
  const dot = el('span', {className: 'dot'});
  const title = el('b');
  const status = el('small');
  const body = el('div', {className: 'body', id: 'purifier-' + nextId++});
  const head = el('button', {type: 'button', className: 'head', 'aria-controls': body.id},
    dot, el('span', {className: 'title'}, title, status), el('span', {className: 'chevron'}));
  expands(head, body, open);

  const name = textField(item, 'name', 'Name', {placeholder: 'Bedroom', maxLength: 64});
  const ip = textField(item, 'ip', 'IP address', {placeholder: '192.168.1.55', inputMode: 'decimal'});
  const id = textField(item, 'id', '', {maxLength: 64});
  const test = tester(item);
  const live = toggle(item, 'observe', 'Live updates', true);
  const polling = numberInput(el('input', {type: 'number', className: 'number', inputMode: 'numeric', min: 10, max: 3600, placeholder: '60'}),
    device, 'polling');
  const stats = el('div', {}, el('p', {textContent: 'No statistics yet.'}));

  const remove = el('button', {type: 'button', className: 'danger', textContent: 'Remove'});
  remove.onclick = () => {
    if (remove.textContent === 'Remove') {
      remove.textContent = 'Remove this purifier?';
      setTimeout(() => { remove.textContent = 'Remove'; }, 4000);
      return;
    }
    items = items.filter(i => i !== item);
    item.card.remove();
    update();
  };

  body.append(
    el('div', {className: 'fields'}, name.node, ip.node), connection(item), test.node,
    el('div', {className: 'group'},
      toggle(item, 'sleep_speed', 'Sleep speed'),
      live, toggle(item, 'filters', 'Filter indicators')),
    ...disclosure('More options', el('div', {},
      el('label', {className: 'option'}, el('b', {textContent: 'Check every (seconds)'}), polling),
      toggle(item, 'allergic_func', 'Allergy mode instead of manual'),
      el('label', {className: 'stack'}, el('b', {textContent: 'Fixed ID'}),
        el('small', {textContent: 'Do not change this later.'}), id.input, id.error))),
    ...disclosure('Connection details', stats),
    el('div', {className: 'actions'}, test.reportButton, remove), test.report);

  item.card = el('section', {className: 'card'}, head, body);
  item.refresh = () => {
    title.textContent = device.name?.trim() || 'New purifier';
    live.hidden = protocolOf(device) !== 'coap';
    if (item.savedIndex == null) status.textContent = 'Not saved yet';
    for (const check of item.checks) check();
    test.refresh();
  };
  item.showStats = s => {
    const good = s?.mode === 'Live' || s?.mode === 'Polling';
    dot.className = 'dot' + (good ? ' good' : s?.mode === 'Offline' ? ' bad' : '');
    const state = {Live: 'Connected', Polling: 'Connected', Offline: 'No response', Stale: 'No recent update', Stopped: 'Stopped'}[s?.mode];
    status.textContent = !state ? 'Waiting for Homebridge' : state + (good && s.lastUpdate ? ' · updated ' + ago(s.lastUpdate) : '');
    if (!s) return;
    const total = s.updates + s.failedReads;
    stats.replaceChildren(pairs('stats', [
      ['Successful reads', total ? s.updates + ' of ' + total : null],
      ['Commands', s.writes + (s.failedWrites ? ', ' + s.failedWrites + ' failed' : '')],
      ['Response time', s.lastMs ? s.lastMs + ' ms' : null],
      ['Last problem', s.lastError ? s.lastError + ', ' + ago(s.lastErrorAt) : 'None']]));
  };
  items = [...items, item];
  $('list').append(item.card);
  item.refresh();
  return name.input;
}

function addNew(device) {
  const id = 'purifier-' + Array.from(crypto.getRandomValues(new Uint8Array(4)), n => n.toString(16).padStart(2, '0')).join('');
  const input = addItem({protocol: 'coap', id, ...device}, undefined, true);
  update();
  input.focus();
}

async function find() {
  const button = $('find');
  const list = $('found');
  const say = text => list.replaceChildren(el('p', {textContent: text}));
  button.disabled = true;
  button.textContent = 'Searching…';
  list.hidden = false;
  say('This takes about 15 seconds.');
  try {
    const found = (await homebridge.request('/find')).filter(f => !items.some(i => i.device.ip === f.ip));
    if (!found.length) say('No new purifiers found. Those already in your list are not shown. Check that others are on your Wi-Fi, or add one by IP address.');
    else list.replaceChildren(...found.map(({ip, protocol, model}) => {
      const add = el('button', {type: 'button', className: 'link', textContent: 'Add', 'aria-label': 'Add ' + ip});
      const row = el('div', {className: 'option'},
        el('span', {}, el('b', {textContent: model ?? 'Philips purifier'}), el('small', {textContent: ip + ' · ' + names[protocol]})), add);
      add.onclick = () => {
        row.remove();
        list.hidden = !list.children.length;
        addNew({ip, protocol});
      };
      return row;
    }));
  } catch {
    say('The search failed. Try again.');
  }
  button.disabled = false;
  button.textContent = 'Find purifiers';
}

async function refreshStats() {
  try {
    const stats = await homebridge.request('/stats');
    for (const item of items) if (item.savedIndex != null) item.showStats(stats[item.savedIndex]);
  } catch { /* Settings that are not valid yet have no statistics. */ }
}

// Follow the color of the Homebridge theme.
function useTheme() {
  const sample = el('button', {className: 'btn btn-primary'});
  document.body.append(sample);
  const color = getComputedStyle(sample).backgroundColor;
  sample.remove();
  if (color !== 'rgba(0, 0, 0, 0)') document.body.style.setProperty('--accent', color);
}

// Settings edited by hand can hold values that the plugin refuses. Make them usable here.
function repair(device) {
  const fixed = {...device, protocol: protocolOf(device)};
  for (const key of ['name', 'ip', 'id']) if (fixed[key] != null) fixed[key] = String(fixed[key]);
  for (const key of ['sleep_speed', 'allergic_func', 'observe', 'filters']) {
    if (typeof fixed[key] !== 'boolean') delete fixed[key];
  }
  return fixed;
}

async function start() {
  [config] = await homebridge.getPluginConfig();
  config ??= {platform: 'philipsAirPurifier', name: 'Philips Air'};
  config.name ||= 'Philips Air';
  const saved = Array.isArray(config.devices) ? config.devices : [];
  saved.forEach((device, index) => {
    if (device && typeof device === 'object') addItem(repair(device), index, saved.length === 1);
  });
  numberInput($('timeout'), config, 'timeout_seconds');
  $('add').onclick = () => addNew({});
  $('find').onclick = find;
  useTheme();
  // Homebridge can add its styles and theme after this page has loaded.
  document.addEventListener('load', useTheme, true);
  new MutationObserver(useTheme).observe(document.body, {attributes: true, attributeFilter: ['class']});
  $('app').hidden = false;
  if (JSON.stringify(saved) !== JSON.stringify(items.map(i => i.device))) update();
  await refreshStats();
  setInterval(() => document.hidden || refreshStats(), 10000);
}
start().catch(() => {
  $('problem').textContent = 'The settings could not be loaded. Close this window and try again.';
  $('problem').hidden = false;
});

"""Build matching USB, HTTPS and GitHub branch catalogs for one iDrive 8 test."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile
import uuid
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parent
BASE = ROOT.parent / 'idrive'
REPO = 'Hexphase/BimmerVision-iD8-TEST'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('output', nargs='?', type=Path, help='Build just this app into a standalone folder')
parser.add_argument('--issue', type=int, help='Build an additional tester from idrive-NNN/trial.json')
args = parser.parse_args()
PRIMARY = args.issue is None
APP_DIR = BASE if PRIMARY else ROOT.parent / f'idrive-{args.issue:03d}'
TRIAL = (ROOT.parent if PRIMARY else APP_DIR) / 'trial.json'
trial = json.loads(TRIAL.read_text())
issue, revision = trial['issue'], trial['testVersion']
if any(type(n) != int or n < 1 or n > 9007199254740991 for n in (issue, revision)):
    raise ValueError('issue and testVersion must each be a positive integer')
if not PRIMARY:
    if issue != args.issue or issue == json.loads((ROOT.parent / 'trial.json').read_text())['issue']:
        raise ValueError('The additional tester must have its own matching issue number')
ID = f'bv-id8-{issue:03d}'
TITLE = f'BV-iD8-{issue:03d}-{revision}'
VERSION = f'0.{issue}.{revision}'
DESCRIPTION = 'Single parked test app. Checks the menu, vehicle data, BMW camera view and USB writes. No recorder or companion tool.'

def encode(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + '\n').encode()


def read(file):
    return json.loads(file.read_text())


def screen():
    meta = read(BASE / 'rhmiData/application.json')
    app = meta['application']

    def uid(label):
        return str(uuid.uuid5(uuid.NAMESPACE_URL, ID + '/' + label))

    for key in app:
        if key.lower().endswith('uuid'):
            app[key] = uid(key)
    app.update(name=ID, version=VERSION, bookmarkUuidPool=[uid('bookmark' + str(i)) for i in range(8)])
    app['entryPoints'][0].update(name=ID, uuid=uid('entry'), textId='SID_TITLE', private=None)
    xml = ET.Element('application')
    state = ET.SubElement(xml, 'container', id='1', type='state', widget='LT_State_Wide_List')
    bar = ET.SubElement(state, 'layoutGroup', id='2', name='Titlebar')
    rows = ET.SubElement(state, 'layoutGroup', id='3', name='List')
    ET.SubElement(rows, 'property', id='3', value='1')
    comps, strings = {}, {}

    def component(name, kind, text, visible):
        idx = str(10 + len(comps))
        sid = 'SID_' + name
        strings[sid] = text
        item = ET.SubElement(bar if kind == 'title' else rows, 'component', id=idx, type=kind)
        props = {'Visible': int(visible)}
        if kind != 'title':
            item.set('widget', 'LT_Button_MediaEntry_1Row' if kind == 'button' else 'LT_ScrollLabel')
            props['Focusable'] = 3 if kind == 'button' else 0
        for num, value in enumerate(props.values(), 2):
            ET.SubElement(item, 'property', id=str(num), value=str(value))
        label = dict(value=sid, type='StringId')
        row = dict(Text=label)
        if kind == 'button':
            row = dict(PrimaryText=label, FrequencyText=dict(value='', type='Text'))
            for key in ('FrequencyVisible', 'IconVisible', 'ProgressVisible', 'IsPlaying'):
                row[key] = dict(value=False, type='Bool')
        comps[idx] = dict(name=name, type=kind, rows=[row],
                          properties={k: dict(value=v, type='UInt') for k, v in props.items()})

    component('TITLE', 'title', TITLE, True)
    component('STATUS', 'label', '1  Diagnostic menu', True)
    component('INFO', 'label', 'Waiting for display updates...', True)
    component('HINT', 'label', 'Stay parked throughout.', True)
    for i in range(1, 5):
        component('LINE' + str(i), 'label', 'Log entry', False)
    for key, value in read(ROOT / 'menu.json').items():
        component(key, 'button', value, key in ('VEHICLE', 'ISSUE', 'STOP', 'EXPORT', 'HISTORY'))
    layout = dict(schemaVersion='1.3.0', containers={'1': dict(type='state', name='HOME', components=comps)})
    ui = 'rhmiData/uiDescriptions/ID8/'
    common = 'rhmiData/variantGroups/Common/'
    image = common + 'images/bimmervision2.png'
    return {'rhmiData/application.json': encode(meta), image: (BASE / image).read_bytes(),
            ui+'uiDescription.json': encode(layout),
            ui+'application.xml': ET.tostring(xml, encoding='utf-8', xml_declaration=True),
            common+'texts/en_GB.json': encode(strings), common+'texts/en_US.json': encode(strings)}


def package():
    pkg = read(BASE / 'package.json')
    pkg.update(name=ID, displayName=TITLE, version=VERSION, description=DESCRIPTION, mguLocalOnly=True)
    if not PRIMARY:
        pkg['oapAppSettings']['loggingId'] = 'B' + ID[-3:]
    files = screen()
    files['package.json'] = encode(pkg)
    files['manifest.json'] = (BASE / 'manifest.json').read_bytes()
    files['npm-shrinkwrap.json'] = encode(dict(name=ID, version=VERSION, lockfileVersion=1))
    files['permissions.json'] = (BASE / 'permissions.json').read_bytes()
    for name in ('LICENSE', 'icon.png'):
        files[name] = (BASE / name).read_bytes()
    files['trial.json'] = TRIAL.read_bytes()
    files['config/base.json'] = encode(dict(rhmiLoadingEnabled=True, entryPointLoadingEnabled=True,
                                            settings={ID:{}}))
    for name in ('boot.js', 'identity.js', 'app.js', 'log.js', 'checks.js', 'storage.js', 'menu.json'):
        files['src/' + name] = (ROOT / name).read_bytes()
    return archive_bytes({'package/'+key: value for key, value in files.items()})


def archive_bytes(files):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode='w', format=tarfile.USTAR_FORMAT) as archive:
        for name, payload in sorted(files.items()):
            entry = tarfile.TarInfo(name)
            entry.size = len(payload)
            archive.addfile(entry, io.BytesIO(payload))
    return gzip.compress(data.getvalue(), mtime=0)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def merged(path, schema, item):
    # Only replace this issue's listing. A USB kit always has its own one-app catalog.
    catalog = read(path) if path.is_file() else dict(schema=schema, components=[])
    if catalog['schema'] != schema:
        raise ValueError('Unexpected catalog schema')
    items = catalog['components']
    for index, old in enumerate(items):
        if old['id'] == ID:
            if old.get('path') != item.get('path'):
                raise ValueError('Issue already belongs to another app folder')
            items[index] = item
            break
        if 'path' in item and old.get('path') == item['path']:
            raise ValueError('App folder already belongs to another issue')
    else:
        items.append(item)
    return encode(catalog)


def publish_tree(entry):
    path = APP_DIR.name
    listing = ROOT.parent / 'mgu-repo.json'
    app = {k:entry[k] for k in ('id','title','version','description','mguHmi','requires')}
    app.update(schema=1, sha256=entry['artifact']['sha256'])
    source = dict(id=ID, kind='app', title=TITLE, path=path, manifest='mgu-app.json',
                  icon='store-icon.png', requires={}, mguHmi=['ID8'],
                  build=dict(node=path+'/build-store.js', output=path+'/store-output.tgz',
                             shared=['install/'+entry['artifact']['name']]))
    contents = merged(listing, 1, source)
    if not PRIMARY:
        for name in ('build-store.js', 'store-icon.png'):
            (APP_DIR / name).write_bytes((BASE / name).read_bytes())
    (APP_DIR / 'mgu-app.json').write_bytes(encode(app))
    listing.write_bytes(contents)


def build(folder, branch=False):
    folder.mkdir(parents=True, exist_ok=True)
    data = package()
    name = ID + '@' + VERSION + '.tgz'
    icon = (BASE / 'store-icon.png').read_bytes()
    artifact = dict(name=name, url=name, size=len(data), sha256=sha(data))
    entry = dict(id=ID, kind='app', title=TITLE, version=VERSION, description=DESCRIPTION,
                 mguHmi=['ID8'], requires={}, artifact=artifact, icon='store-icon.png', iconSha256=sha(icon))
    guide = (ROOT / 'guide.txt').read_text()
    for key, value in [('@APP@', TITLE), ('@ID@', ID), ('@REPO@', REPO)]:
        guide = guide.replace(key, value)
    assets = {name:data, 'store-icon.png':icon, 'catalog.json':encode(dict(schema=2,components=[entry]))}
    usb = {'mgu-repo/' + ID + '/' + filename:payload for filename,payload in assets.items()}
    guide_name = 'READ-ME-FIRST.txt' if PRIMARY or not branch else TITLE+'-README.txt'
    usb['READ-ME-FIRST.txt'] = assets[guide_name] = guide.encode()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as bundle:
        for path, payload in usb.items():
            info = zipfile.ZipInfo(path, (2026, 12, 30, 0, 0, 0))
            info.external_attr = 0o100644 << 16
            bundle.writestr(info, payload)
    assets[TITLE + '-USB.zip'] = buffer.getvalue()
    if branch:
        assets['catalog.json'] = merged(folder / 'catalog.json', 2, entry)
        publish_tree(entry)
    sums = {k:sha(v) for k,v in assets.items()}
    if branch:
        # Include the other tester's files without repackaging their build.
        for other in json.loads(assets['catalog.json'])['components']:
            if other['id'] == ID:
                continue
            label = other['title']
            guide = label+'-README.txt'
            if not (folder / guide).exists():
                guide = 'READ-ME-FIRST.txt'
            for name in (other['artifact']['name'], label+'-USB.zip', guide):
                sums[name] = sha((folder / name).read_bytes())
    assets['SHA256SUMS'] = ''.join(value + '  ' + name + '\n' for name,value in sorted(sums.items())).encode()
    for filename, payload in assets.items():
        target = folder / filename
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(payload)
    print(TITLE, VERSION, folder / (TITLE + '-USB.zip'))


if __name__ == '__main__':
    build(args.output or ROOT.parent / 'install', branch=args.output is None)

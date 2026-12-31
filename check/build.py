"""Build matching USB, HTTPS and GitHub branch catalogs for one iDrive 8 test."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import uuid
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parent
BASE = ROOT.parent / 'idrive'
REPO = 'Hexphase/BimmerVision-iD8-TEST'
identity = json.loads(subprocess.check_output(['node', str(ROOT / 'identity.js')]))
ID, TITLE, VERSION = (identity[k] for k in ('id', 'title', 'version'))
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
    files = screen()
    files['package.json'] = encode(pkg)
    files['manifest.json'] = (BASE / 'manifest.json').read_bytes()
    files['npm-shrinkwrap.json'] = encode(dict(name=ID, version=VERSION, lockfileVersion=1))
    files['permissions.json'] = (BASE / 'permissions.json').read_bytes()
    for name in ('LICENSE', 'icon.png'):
        files[name] = (BASE / name).read_bytes()
    files['trial.json'] = (ROOT.parent / 'trial.json').read_bytes()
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


def publish_tree(entry):
    root = ROOT.parent
    app = {k:entry[k] for k in ('id','title','version','description','mguHmi','requires')}
    app.update(schema=1, sha256=entry['artifact']['sha256'])
    (BASE / 'mgu-app.json').write_bytes(encode(app))
    source = dict(id=ID, kind='app', title=TITLE, path='idrive', manifest='mgu-app.json',
                  icon='store-icon.png', requires={}, mguHmi=['ID8'],
                  build=dict(node='idrive/build-store.js', output='idrive/store-output.tgz',
                             shared=['install/'+entry['artifact']['name']]))
    (root / 'mgu-repo.json').write_bytes(encode(dict(schema=1, components=[source])))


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
    usb['READ-ME-FIRST.txt'] = assets['READ-ME-FIRST.txt'] = guide.encode()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as bundle:
        for path, payload in usb.items():
            info = zipfile.ZipInfo(path, (2026, 12, 30, 0, 0, 0))
            info.external_attr = 0o100644 << 16
            bundle.writestr(info, payload)
    assets[TITLE + '-USB.zip'] = buffer.getvalue()
    assets['SHA256SUMS'] = ''.join(sha(v) + '  ' + k + '\n' for k,v in sorted(assets.items())).encode()
    for filename, payload in assets.items():
        target = folder / filename
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(payload)
    if branch:
        publish_tree(entry)
    print(TITLE, VERSION, folder / (TITLE + '-USB.zip'))


if __name__ == '__main__':
    if len(sys.argv) == 1:
        build(ROOT.parent / 'install', branch=True)
    else:
        build(Path(sys.argv[1]))

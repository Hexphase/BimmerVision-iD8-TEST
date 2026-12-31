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
ID, TOOL, TITLE, VERSION = (identity[k] for k in ('id', 'toolId', 'title', 'version'))
DESCRIPTION = 'Parked step-by-step diagnostics. Includes a USB test and optional 30-second capture with the x86-64 Sample tool.'
TOOLS = ROOT.parent / 'recorder/files'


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
    component('STATUS', 'label', 'Opening check...', True)
    component('INFO', 'label', 'Checking runtime...', True)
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
    for name in ('identity.js', 'app.js', 'log.js', 'checks.js', 'capture.js', 'menu.json'):
        files['src/' + name] = (ROOT / name).read_bytes()
    for name in ('io.js', 'usb.js', 'archive.js', 'rtp.js'):
        files['recorder/files/' + name] = (TOOLS / name).read_bytes()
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


def optional_tool():
    ident = TOOL
    tool = dict(id=ident, kind='tool', version=VERSION, mguHmi=['ID8'], optional=True,
                title=TITLE + ' Sample (x86-64)',
                description='Optional camera receiver for ' + TITLE + '. No background service.',
                uninstallable=True, requires={'mgu-deploy':'0.8.18','mgu-updater':'0.8.45'})
    items = {key:(TOOLS / key).read_bytes() for key in ('receiver','RECEIVER-PROVENANCE.json','LICENSE')}
    if sha(items['receiver']) != 'ac8bdc18c40a5864294193f92e817b4c1e5429c75a8ec335b9a5d9266ac10b80':
        raise ValueError('Unexpected camera receiver')
    component = dict(tool, units=[], enable=[], restart=[], files=[
        dict(path=k, mode='0755' if k == 'receiver' else '0644', sha256=sha(v), **{'from':'files/'+k})
        for k,v in items.items()])
    files = {'files/'+k:v for k,v in items.items()}
    files['component.json'] = encode(component)
    data = archive_bytes(files)
    name = ident + '@' + VERSION + '.tgz'
    tool['artifact'] = dict(name=name, url=name, size=len(data), sha256=sha(data))
    return tool, data, component


def publish_tree(entry, tool, component):
    root = ROOT.parent
    app = {k:entry[k] for k in ('id','title','version','description','mguHmi','requires')}
    app.update(schema=1, sha256=entry['artifact']['sha256'])
    (BASE / 'mgu-app.json').write_bytes(encode(app))
    (TOOLS.parent / 'component.json').write_bytes(encode(component))
    source = dict(id=ID, kind='app', title=TITLE, path='idrive', manifest='mgu-app.json',
                  icon='store-icon.png', requires={}, mguHmi=['ID8'],
                  build=dict(node='idrive/build-store.js', output='idrive/store-output.tgz',
                             shared=['install/'+entry['artifact']['name']]))
    sample = dict(id=TOOL, kind='tool', title=tool['title'], path='recorder', optional=True,
                  uninstallable=True, mguHmi=['ID8'])
    (root / 'mgu-repo.json').write_bytes(encode(dict(schema=1, components=[source,sample])))


def build(folder, branch=False):
    folder.mkdir(parents=True, exist_ok=True)
    data = package()
    name = ID + '@' + VERSION + '.tgz'
    icon = (BASE / 'store-icon.png').read_bytes()
    artifact = dict(name=name, url=name, size=len(data), sha256=sha(data))
    entry = dict(id=ID, kind='app', title=TITLE, version=VERSION, description=DESCRIPTION,
                 mguHmi=['ID8'], requires={}, artifact=artifact, icon='store-icon.png', iconSha256=sha(icon))
    tool, receiver, tool_manifest = optional_tool()
    components = [entry, tool]
    guide = (ROOT / 'guide.txt').read_text()
    for key, value in [('@APP@', TITLE), ('@ID@', ID), ('@TOOL@', TOOL), ('@REPO@', REPO)]:
        guide = guide.replace(key, value)
    assets = {name:data, tool['artifact']['name']:receiver, 'store-icon.png':icon,
              'READ-ME-FIRST.txt':guide.encode(),
              'catalog.json':encode(dict(schema=2, components=components))}
    usb = {'READ-ME-FIRST.txt':guide.encode()}
    for component in components:
        prefix = 'mgu-repo/' + component['id'] + '/'
        file = component['artifact']['name']
        usb[prefix + file] = assets[file]
        usb[prefix + 'catalog.json'] = encode(dict(schema=2, components=[component]))
        if 'icon' in component:
            usb[prefix + 'store-icon.png'] = icon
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
        publish_tree(entry, tool, tool_manifest)
    print(TITLE, VERSION, folder / (TITLE + '-USB.zip'))


if __name__ == '__main__':
    if len(sys.argv) == 1:
        build(ROOT.parent / 'install', branch=True)
    else:
        build(Path(sys.argv[1]))

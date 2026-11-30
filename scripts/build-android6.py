#!/usr/bin/env python3
"""Build the Android 6 test distribution in a temporary project."""

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parent.parent
CAPACITOR_ANDROID = '@capacitor/android@7.6.11'
WEBVIEW_POLYFILLS = 'core-js-bundle@3.51.0'


def run(*command, cwd=ROOT):
    subprocess.run(command, cwd=cwd, check=True)


def pack(package, directory):
    run('npm', 'pack', '--ignore-scripts', '--quiet', package, cwd=directory)
    (archive,) = directory.glob('*.tgz')
    with tarfile.open(archive) as contents:
        contents.extractall(directory, filter='data')
    return directory / 'package'


def replace(path, pattern, updated):
    content, count = re.subn(pattern, lambda _: updated, path.read_text(), flags=re.MULTILINE)
    if count != 1:
        raise RuntimeError(f'Expected one match for {pattern!r} in {path.name}, found {count}')
    path.write_text(content)


def prepare_web(stage):
    web = stage / 'dist'
    run('pnpm', 'exec', 'vite', 'build', '--mode', 'android6', '--target', 'chrome64',
        '--outDir', str(web), '--emptyOutDir')
    directory = stage / 'polyfills'
    directory.mkdir()
    polyfills = pack(WEBVIEW_POLYFILLS, directory)
    javascript = re.sub(r'^//# sourceMappingURL=.*$', '', (polyfills / 'minified.js').read_text(),
                        flags=re.MULTILINE)
    (web / 'android6-compat.js').write_text(javascript)
    shutil.copyfile(polyfills / 'LICENSE', web / 'android6-compat-LICENSE.txt')
    replace(web / 'index.html', r'^    <script type="module"',
            '    <script src="./android6-compat.js"></script>\n    <script type="module"')
    for css in (web / 'assets').glob('*.css'):
        css.write_text(re.sub(r'(\d)dvh\b', r'\1vh', css.read_text()))


def prepare_android(stage, version_code, version_name, debug):
    # Copy source from the working tree. Gradle caches, outputs, and signing files stay outside it.
    files = subprocess.check_output(['git', 'ls-files', '-z', 'android'], cwd=ROOT)
    for entry in files.decode().split('\0'):
        if not entry or entry.startswith('android/.idea/'):
            continue
        destination = stage / entry
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / entry, destination)
    android = stage / 'android'
    sdk_properties = ROOT / 'android/local.properties'
    if sdk_properties.is_file():
        shutil.copyfile(sdk_properties, android / 'local.properties')
    shutil.copyfile(ROOT / 'package.json', stage / 'package.json')
    (stage / 'node_modules').symlink_to(ROOT / 'node_modules', target_is_directory=True)

    config = json.loads((ROOT / 'capacitor.config.json').read_text())
    config.get('plugins', {}).pop('SystemBars', None)
    config['android']['adjustMarginsForEdgeToEdge'] = 'auto'
    (stage / 'capacitor.config.json').write_text(json.dumps(config))
    run('pnpm', 'exec', 'cap', 'sync', 'android', cwd=stage)

    directory = stage / 'capacitor'
    directory.mkdir()
    capacitor = pack(CAPACITOR_ANDROID, directory)
    # Use the same AGP as the host project with the API 36 toolchain.
    replace(capacitor / 'capacitor/build.gradle', r'com\.android\.tools\.build:gradle:8\.7\.2',
            'com.android.tools.build:gradle:8.13.0')
    replace(android / 'capacitor.settings.gradle', r"^project\(':capacitor-android'\)\.projectDir = .*$",
            "project(':capacitor-android').projectDir = new File('../capacitor/package/capacitor')")
    replace(android / 'variables.gradle', r'^    minSdkVersion = \d+$', '    minSdkVersion = 23')
    replace(android / 'variables.gradle', r"^    cordovaAndroidVersion = '.*'$",
            "    cordovaAndroidVersion = '10.1.1'")

    app_gradle = android / 'app/build.gradle'
    replace(app_gradle, r'^        versionCode \d+$', f'        versionCode {version_code}')
    replace(app_gradle, r'^        versionName "[^"]+"$', f'        versionName "{version_name}"')
    if debug:
        replace(app_gradle, r'^    buildTypes \{$',
                '    buildTypes {\n        debug {\n            applicationIdSuffix ".android6test"\n        }')
        strings = android / 'app/src/main/res/values/strings.xml'
        strings.write_text(strings.read_text().replace(
            '>Volleyball Scoreboard<', '>Volleyball Scoreboard (Android 6 Test)<'
        ))
    return android


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('format', choices=['apk', 'bundle'])
    parser.add_argument('--version-code', type=int, required=True)
    parser.add_argument('--version-name', required=True)
    args = parser.parse_args()
    if not 0 < args.version_code <= 2_100_000_000:
        parser.error('version code must be between 1 and 2100000000')
    if not re.fullmatch(r'[0-9]+(?:\.[0-9]+)+(?:-[A-Za-z0-9.]+)?', args.version_name):
        parser.error('use a version name such as 1.2.3')

    debug = args.format == 'apk'
    signing = ROOT / 'android/keystore.properties'
    if not debug and not signing.is_file():
        parser.error('configure android/keystore.properties with the existing upload key')

    with tempfile.TemporaryDirectory(prefix='volleyball-android6-') as directory:
        stage = Path(directory)
        prepare_web(stage)
        android = prepare_android(stage, args.version_code, args.version_name, debug)
        name = f'VolleyballScoreboard-{args.version_name}-{args.version_code}'
        if debug:
            run('./gradlew', 'assembleDebug', cwd=android)
            source = android / 'app/build/outputs/apk/debug/app-debug.apk'
            output = ROOT / 'artifacts/android' / f'{name}-Android6-Test.apk'
        else:
            run('./gradlew', 'bundleRelease', f'-PandroidUploadSigningFile={signing}', cwd=android)
            source = android / 'app/build/outputs/bundle/release/app-release.aab'
            output = ROOT / 'artifacts/android' / f'{name}-Android6.aab'
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, output)
    print(output.relative_to(ROOT))


if __name__ == '__main__':
    main()

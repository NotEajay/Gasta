import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function verifyBundledSources(sourceMap, projectRoot) {
  const checked = new Set();
  function visit(map) {
    if (map.sections) {
      for (const section of map.sections) visit(section.map);
      return;
    }
    for (let i = 0; i < (map.sources ?? []).length; i++) {
      const source = map.sources[i].replaceAll('\\', '/');
      if (source.includes('/node_modules/')) continue;
      const match = source.match(/(?:^|\/)((?:app|components|hooks|lib|constants|types)\/.*\.[cm]?[jt]sx?)$/);
      if (!match) continue;
      const relative = match[1];
      const file = path.join(projectRoot, relative);
      if (!fs.existsSync(file) || map.sourcesContent?.[i] !== fs.readFileSync(file, 'utf8')) {
        throw new Error(`Stale Android bundle source: ${relative}. Refusing to publish this APK.`);
      }
      checked.add(relative);
    }
  }
  visit(sourceMap);
  for (const required of ['app/(tabs)/home.tsx', 'app/(tabs)/budget.tsx',
    'app/(tabs)/vehicles.tsx', 'app/(tabs)/trip/index.tsx',
    'hooks/useHomeFuelNews.ts', 'lib/services/fuelNews.ts', 'components/ui/SuccessMessage.tsx']) {
    if (!checked.has(required)) throw new Error(`Android bundle is missing current module: ${required}`);
  }
  return checked.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const project = path.resolve(process.argv[2]);
  const map = JSON.parse(fs.readFileSync(path.join(project,
    'android/app/build/intermediates/sourcemaps/react/release/index.android.bundle.packager.map'), 'utf8'));
  console.log(`Verified ${verifyBundledSources(map, project)} bundled app sources against the build snapshot.`);
}

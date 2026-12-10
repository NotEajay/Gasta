// Package the existing approved wordmark symbol for native launcher masks.
const fs = require('node:fs');
const path = require('node:path');
const Jimp = require('../mobile/node_modules/jimp-compact');
const images = path.join(__dirname, '../mobile/assets/images');
(async () => {
  const symbol = await Jimp.read(path.join(images, 'gasta-wordmark.png'));
  await symbol.clone().crop(110, 24, 1930, 676).writeAsync(path.join(images, 'gasta-wordmark-trimmed.png'));
  await symbol.clone().crop(110, 24, 534, 676).writeAsync(path.join(images, 'gasta-symbol.png'));
  symbol.crop(110, 24, 534, 676).contain(600, 600);
  const foreground = new Jimp(1024, 1024, 0x00000000);
  foreground.composite(symbol, 212, 212);
  await foreground.writeAsync(path.join(images, 'gasta-launcher-foreground.png'));
  const icon = new Jimp(1024, 1024, 0xf5f6f7ff);
  icon.composite(foreground, 0, 0);
  await icon.writeAsync(path.join(images, 'gasta-launcher.png'));
  const monochrome = foreground.clone();
  monochrome.scan(0, 0, 1024, 1024, function (_x, _y, i) {
    this.bitmap.data[i] = this.bitmap.data[i + 1] = this.bitmap.data[i + 2] = 255;
  });
  await monochrome.writeAsync(path.join(images, 'gasta-launcher-monochrome.png'));
  console.log('Packaged approved GasTa symbol into native launcher assets.');
})().catch(error => { console.error(error.message); process.exitCode = 1; });

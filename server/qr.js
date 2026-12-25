const QRCode = require('qrcode');

const svgCache = new Map();

async function getQrSvg(payload) {
  if (svgCache.has(payload)) {
    return svgCache.get(payload);
  }
  const svg = await QRCode.toString(payload, {
    type: 'svg',
    errorCorrectionLevel: 'H',
    margin: 2,
    width: 280,
    color: {
      dark: '#0f172a',
      light: '#ffffff'
    }
  });
  svgCache.set(payload, svg);
  return svg;
}

module.exports = {
  getQrSvg
};

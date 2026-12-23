const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

function isPcmWav16kMono(wavBuffer) {
  if (!Buffer.isBuffer(wavBuffer) || wavBuffer.length < 44) return false;
  if (wavBuffer.toString('ascii', 0, 4) !== 'RIFF' || wavBuffer.toString('ascii', 8, 12) !== 'WAVE') return false;
  let offset = 12;
  let fmtOk = false;
  let dataOk = false;
  while (offset + 8 <= wavBuffer.length) {
    const id = wavBuffer.toString('ascii', offset, offset + 4);
    const size = wavBuffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start > wavBuffer.length) return false;
    if (id === 'fmt ') {
      if (size < 16 || start + 16 > wavBuffer.length) return false;
      const audioFormat = wavBuffer.readUInt16LE(start);
      const channels = wavBuffer.readUInt16LE(start + 2);
      const sampleRate = wavBuffer.readUInt32LE(start + 4);
      const bits = wavBuffer.readUInt16LE(start + 14);
      if (audioFormat !== 1 || channels !== 1 || sampleRate !== 16000 || bits !== 16) return false;
      fmtOk = true;
    } else if (id === 'data') {
      if (size < 2) return false;
      dataOk = true;
    }
    offset = start + size + (size % 2);
    if (offset < start) return false;
  }
  return fmtOk && dataOk;
}

function wavToMp4(wavBuffer) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'wav', '-i', 'pipe:0',
      '-c:a', 'aac', '-b:a', '64k',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4', 'pipe:1'
    ]);
    const chunks = [];
    const errors = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => errors.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(Buffer.concat(errors).toString() || 'Could not convert speech to MP4'));
        return;
      }
      const mp4 = Buffer.concat(chunks);
      if (mp4.length < 32) {
        reject(new Error('Could not convert speech to MP4'));
        return;
      }
      resolve(mp4);
    });
    child.stdin.on('error', () => {});
    child.stdin.write(wavBuffer);
    child.stdin.end();
  });
}

module.exports = { wavToMp4, isPcmWav16kMono };

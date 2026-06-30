import dotenv from 'dotenv';
import path from 'path';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Upload } from '@aws-sdk/lib-storage';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegPath from 'ffmpeg-static';
import ffprobePath from 'ffprobe-static';
import { PassThrough } from 'stream';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
ffmpeg.setFfmpegPath(ffmpegPath);
ffmpeg.setFfprobePath(ffprobePath.path);

const s3 = new S3Client({
  endpoint: process.env.WASABI_ENDPOINT,
  region: process.env.WASABI_REGION,
  credentials: {
    accessKeyId: process.env.WASABI_ACCESS_KEY_ID,
    secretAccessKey: process.env.WASABI_SECRET_ACCESS_KEY,
  },
  forcePathStyle: true,
});

const bucket = process.env.WASABI_BUCKET_NAME;

// All movies to process
const files = [
  'FROM Season 4 Complete.mkv',
  'In the Grey 2026.mkv',
  'ORomeo 2026.mkv',
  'Pathaan 2023.mkv',
  'Tiger 3 2023.mkv',
];

async function getFreshUrl(key) {
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  return getSignedUrl(s3, command, { expiresIn: 21600 });
}

function probeStreams(url) {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(url, (err, metadata) => {
      if (err) reject(err);
      else resolve(metadata.streams);
    });
  });
}

// Transcode a single audio track to AAC and upload directly to Wasabi via pipe
function transcodeAndUpload(inputUrl, outputKey, audioStreamIndex, label) {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    const passThrough = new PassThrough({ highWaterMark: 64 * 1024 * 1024 });

    const upload = new Upload({
      client: s3,
      params: { Bucket: bucket, Key: outputKey, Body: passThrough, ContentType: 'video/x-matroska' },
      partSize: 16 * 1024 * 1024,
      queueSize: 4,
      leavePartsOnError: false,
    });

    ffmpeg(inputUrl)
      .inputOptions(['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '60'])
      .outputOptions([
        '-map', '0:v',
        '-map', `0:a:${audioStreamIndex}`,  // Only map the specific audio track
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-f', 'matroska',
      ])
      .on('start', () => console.log(`  ${label} → uploading as "${outputKey}"...`))
      .on('progress', (p) => {
        const secs = Math.round((Date.now() - startTime) / 1000);
        process.stdout.write(`\r  ${label} progress: ${p.timemark || '?'} | ${secs}s elapsed   `);
      })
      .on('end', () => {
        console.log(`\n  ${label} transcode done. Finalizing upload...`);
        passThrough.end();
        resolve();
      })
      .on('error', (err) => {
        passThrough.destroy(err);
        reject(new Error(`${label} ffmpeg error: ${err.message}`));
      })
      .pipe(passThrough, { end: false });

    // Wait for both stream finish and upload completion
    Promise.all([
      new Promise((res, rej) => {
        passThrough.once('finish', res);
        passThrough.once('error', rej);
      }),
      upload.done()
    ]).then(() => resolve()).catch(reject);
  });
}

async function processMovie(key) {
  const label = `[${key.split(' ').slice(0, 2).join(' ')}]`;
  console.log(`\n── ${key} ──`);

  // Step 1: Get fresh URL and probe what audio tracks exist
  console.log(`  Probing audio tracks...`);
  const url = await getFreshUrl(key);
  const streams = await probeStreams(url);
  const audioStreams = streams.filter(s => s.codec_type === 'audio');

  console.log(`  Found ${audioStreams.length} audio stream(s):`);
  audioStreams.forEach((s, i) => {
    console.log(`    Track ${i}: codec=${s.codec_name}, lang=${s.tags?.language || 'unknown'}`);
  });

  if (audioStreams.length >= 2) {
    // Dual audio movie — find Hindi and English tracks
    let hindiIdx = 0, englishIdx = 1;
    audioStreams.forEach((s, i) => {
      const lang = (s.tags?.language || '').toLowerCase();
      if (lang === 'hin' || lang === 'hi') hindiIdx = i;
      if (lang === 'eng' || lang === 'en') englishIdx = i;
    });

    console.log(`  Dual audio detected. Hindi track=${hindiIdx}, English track=${englishIdx}`);

    const hindiKey = key.replace('.mkv', '_Hindi.mkv');
    const englishKey = key.replace('.mkv', '_English.mkv');

    // Get a fresh URL for each operation to prevent expiry
    const url1 = await getFreshUrl(key);
    await transcodeAndUpload(url1, hindiKey, hindiIdx, `${label}[Hindi]`);

    const url2 = await getFreshUrl(key);
    await transcodeAndUpload(url2, englishKey, englishIdx, `${label}[English]`);

    console.log(`  ✅ Created: ${hindiKey}`);
    console.log(`  ✅ Created: ${englishKey}`);

  } else {
    // Single audio — just convert to AAC and overwrite
    console.log(`  Single audio. Converting to AAC...`);
    const freshUrl = await getFreshUrl(key);
    await transcodeAndUpload(freshUrl, key, 0, `${label}[Single]`);
    console.log(`  ✅ Fixed: ${key}`);
  }
}

(async () => {
  console.log(`\n=== Audio Splitter (Parallel) ===`);
  console.log(`Processing ${files.length} movies simultaneously...\n`);

  const results = await Promise.allSettled(files.map(processMovie));

  console.log('\n\n=== Final Results ===');
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') console.log(`✅ ${files[i]}`);
    else console.error(`❌ ${files[i]}: ${r.reason?.message}`);
  });
  console.log('\nDone! Dual-audio movies now have _Hindi.mkv and _English.mkv in Wasabi.');
})();

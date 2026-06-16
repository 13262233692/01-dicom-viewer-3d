import express from 'express';
import cors from 'cors';

const app = express();
const PORT = 3001;

app.use(cors());

console.log('Starting DICOM server...');

app.get('/api/metadata', (req, res) => {
  console.log('GET /api/metadata');
  res.json({
    sliceCount: 64,
    width: 64,
    height: 64,
    pixelSpacing: [1.0, 1.0, 1.0]
  });
});

app.get('/api/volume', (req, res) => {
  console.log('GET /api/volume - generating volume data');
  const width = 64, height = 64, depth = 64;
  const data = Buffer.alloc(width * height * depth * 2);
  
  for (let i = 0; i < width * height * depth; i++) {
    const x = i % width;
    const y = Math.floor(i / width) % height;
    const z = Math.floor(i / (width * height));
    const dx = x - 32, dy = y - 32, dz = z - 32;
    const dist = Math.sqrt(dx*dx + dy*dy + dz*dz);
    const distCube = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
    
    let val = -1000;
    if (dist < 20) val = 1000;
    else if (distCube < 25 && dist > 22) val = 500;
    else if (z > 27 && z < 37 && dist > 26) val = 200;
    
    data.writeInt16LE(val, i * 2);
  }
  
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': data.length,
    'X-Volume-Width': width,
    'X-Volume-Height': height,
    'X-Volume-Slices': depth,
    'X-Pixel-Spacing': '1.0,1.0,1.0'
  });
  res.end(data);
  console.log('Volume data sent');
});

app.get('/api/slices', (req, res) => {
  const files = [];
  for (let i = 0; i < 64; i++) {
    files.push(`slice_${i.toString().padStart(4, '0')}.raw`);
  }
  res.json({ count: 64, files });
});

const server = app.listen(PORT, () => {
  console.log(`DICOM proxy server running on http://localhost:${PORT}`);
  console.log('Available endpoints:');
  console.log('  GET /api/metadata');
  console.log('  GET /api/volume');
  console.log('  GET /api/slices');
});

server.on('error', (err) => {
  console.error('Server error:', err);
});

process.on('SIGINT', () => {
  console.log('Shutting down server...');
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

const DATA_DIR = path.join(__dirname, '..', 'data');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function generateSampleSlices() {
  const sliceCount = 64;
  const width = 64;
  const height = 64;
  
  for (let z = 0; z < sliceCount; z++) {
    const buffer = Buffer.alloc(width * height * 2);
    
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const centerX = width / 2;
        const centerY = height / 2;
        const centerZ = sliceCount / 2;
        
        const dx = x - centerX;
        const dy = y - centerY;
        const dz = z - centerZ;
        
        const distSphere = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const distCube = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
        
        let value = -1000;
        
        if (distSphere < 20) {
          value = 1000;
        } else if (distCube < 25 && distSphere > 22) {
          value = 500;
        } else if (z > sliceCount / 2 - 5 && z < sliceCount / 2 + 5 && distSphere > 26) {
          value = 200;
        }
        
        const idx = (y * width + x) * 2;
        buffer.writeInt16LE(value, idx);
      }
    }
    
    fs.writeFileSync(path.join(DATA_DIR, `slice_${z.toString().padStart(4, '0')}.raw`), buffer);
  }
  
  const metadata = {
    sliceCount,
    width,
    height,
    pixelSpacing: [1.0, 1.0, 1.0],
    bitsAllocated: 16,
    samplesPerPixel: 1,
    photometricInterpretation: 'MONOCHROME2'
  };
  
  fs.writeFileSync(path.join(DATA_DIR, 'metadata.json'), JSON.stringify(metadata, null, 2));
  console.log(`Generated ${sliceCount} sample slices in ${DATA_DIR}`);
}

generateSampleSlices();

app.get('/api/slices', (req, res) => {
  fs.readdir(DATA_DIR, (err, files) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to read data directory' });
    }
    
    const rawFiles = files.filter(f => f.endsWith('.raw')).sort();
    res.json({
      count: rawFiles.length,
      files: rawFiles
    });
  });
});

app.get('/api/metadata', (req, res) => {
  const metadataPath = path.join(DATA_DIR, 'metadata.json');
  if (fs.existsSync(metadataPath)) {
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    res.json(metadata);
  } else {
    res.status(404).json({ error: 'Metadata not found' });
  }
});

app.get('/api/slice/:index', (req, res) => {
  const index = parseInt(req.params.index);
  const filePath = path.join(DATA_DIR, `slice_${index.toString().padStart(4, '0')}.raw`);
  
  if (fs.existsSync(filePath)) {
    const stat = fs.statSync(filePath);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': stat.size
    });
    
    const readStream = fs.createReadStream(filePath);
    readStream.pipe(res);
  } else {
    res.status(404).json({ error: `Slice ${index} not found` });
  }
});

app.get('/api/volume', async (req, res) => {
  try {
    const metadataPath = path.join(DATA_DIR, 'metadata.json');
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    
    const { sliceCount, width, height } = metadata;
    const totalSize = sliceCount * width * height * 2;
    
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': totalSize,
      'X-Volume-Width': width,
      'X-Volume-Height': height,
      'X-Volume-Slices': sliceCount,
      'X-Pixel-Spacing': metadata.pixelSpacing.join(',')
    });
    
    for (let i = 0; i < sliceCount; i++) {
      const slicePath = path.join(DATA_DIR, `slice_${i.toString().padStart(4, '0')}.raw`);
      const sliceData = fs.readFileSync(slicePath);
      res.write(sliceData);
    }
    
    res.end();
  } catch (err) {
    console.error('Error streaming volume:', err);
    res.status(500).json({ error: 'Failed to stream volume data' });
  }
});

app.listen(PORT, () => {
  console.log(`DICOM proxy server running on http://localhost:${PORT}`);
});

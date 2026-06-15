// storage/LocalStorage.js
// Local file storage implementation using Node.js fs + Sharp for WebP optimization.
// Stores files under the project root's /uploads directory.

const fs = require('fs').promises;
const path = require('path');
const sharp = require('sharp');
const Store = require('./Store');

const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');
const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

class LocalStorage extends Store {
  constructor() {
    super();
    this._uploadsDir = UPLOADS_DIR;
  }

  async _ensureUploadsDir() {
    await fs.mkdir(this._uploadsDir, { recursive: true });
  }

  async store(buffer, filePath) {
    await this._ensureUploadsDir();

    // Optimize with Sharp: convert to WebP, resize if needed
    const optimizedBuffer = await sharp(buffer)
      .resize(1200, 1200, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .toFormat('webp')
      .webp({ quality: 80 })
      .toBuffer();

    const fullPath = path.join(this._uploadsDir, filePath);
    const dir = path.dirname(fullPath);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(fullPath, optimizedBuffer);

    return this.getUrl(filePath);
  }

  async delete(filePath) {
    const fullPath = path.join(this._uploadsDir, filePath);
    try {
      await fs.unlink(fullPath);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  getUrl(filePath) {
    return `${BASE_URL}/uploads/${filePath}`;
  }
}

module.exports = LocalStorage;

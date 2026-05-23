/**
 * Generate a favicon.ico and icon.png for Lumare.
 * Uses Canvas API via sharp-less approach — creates a minimal ICO file.
 *
 * Run: node electron/generate-icon.js
 */

const fs = require("fs");
const path = require("path");

// Generate a 256x256 PNG with the "L" logo
// This is a minimal PNG generator for a simple icon
function createPNG(size) {
  // We'll create a BMP-style icon since ICO supports embedded BMPs
  // For a proper icon, we encode a minimal valid PNG

  // Create raw RGBA pixel data
  const pixels = Buffer.alloc(size * size * 4, 0);

  // Fill with dark background (#080808)
  for (let i = 0; i < size * size; i++) {
    pixels[i * 4]     = 8;   // R
    pixels[i * 4 + 1] = 8;   // G
    pixels[i * 4 + 2] = 8;   // B
    pixels[i * 4 + 3] = 255; // A
  }

  // Draw the "L" shape in blue (#3b82f6)
  const r = 59, g = 130, b = 246;
  const margin = Math.floor(size * 0.22);
  const strokeW = Math.max(Math.floor(size * 0.18), 2);
  const bottomY = size - margin;

  // Vertical bar of L
  for (let y = margin; y < bottomY; y++) {
    for (let x = margin; x < margin + strokeW; x++) {
      if (x >= 0 && x < size && y >= 0 && y < size) {
        const idx = (y * size + x) * 4;
        pixels[idx] = r; pixels[idx+1] = g; pixels[idx+2] = b; pixels[idx+3] = 255;
      }
    }
  }

  // Horizontal bar of L
  const hEnd = size - margin;
  for (let y = bottomY - strokeW; y < bottomY; y++) {
    for (let x = margin; x < hEnd; x++) {
      if (x >= 0 && x < size && y >= 0 && y < size) {
        const idx = (y * size + x) * 4;
        pixels[idx] = r; pixels[idx+1] = g; pixels[idx+2] = b; pixels[idx+3] = 255;
      }
    }
  }

  return pixels;
}

// Create ICO file format
function createICO(sizes) {
  const images = sizes.map(size => {
    const pixels = createPNG(size);
    // Create BMP DIB header + pixel data for ICO embedding
    const dibHeaderSize = 40;
    const rowSize = size * 4; // BGRA, no padding needed for 4-byte pixels
    const pixelDataSize = rowSize * size;
    const maskRowSize = Math.ceil(size / 32) * 4;
    const maskSize = maskRowSize * size;
    const dataSize = dibHeaderSize + pixelDataSize + maskSize;

    const buf = Buffer.alloc(dataSize);
    let offset = 0;

    // BITMAPINFOHEADER
    buf.writeUInt32LE(40, offset); offset += 4;           // biSize
    buf.writeInt32LE(size, offset); offset += 4;           // biWidth
    buf.writeInt32LE(size * 2, offset); offset += 4;       // biHeight (doubled for ICO)
    buf.writeUInt16LE(1, offset); offset += 2;             // biPlanes
    buf.writeUInt16LE(32, offset); offset += 2;            // biBitCount
    buf.writeUInt32LE(0, offset); offset += 4;             // biCompression
    buf.writeUInt32LE(pixelDataSize + maskSize, offset); offset += 4; // biSizeImage
    buf.writeInt32LE(0, offset); offset += 4;              // biXPelsPerMeter
    buf.writeInt32LE(0, offset); offset += 4;              // biYPelsPerMeter
    buf.writeUInt32LE(0, offset); offset += 4;             // biClrUsed
    buf.writeUInt32LE(0, offset); offset += 4;             // biClrImportant

    // Pixel data (bottom-up, BGRA)
    for (let y = size - 1; y >= 0; y--) {
      for (let x = 0; x < size; x++) {
        const srcIdx = (y * size + x) * 4;
        buf[offset++] = pixels[srcIdx + 2]; // B
        buf[offset++] = pixels[srcIdx + 1]; // G
        buf[offset++] = pixels[srcIdx];     // R
        buf[offset++] = pixels[srcIdx + 3]; // A
      }
    }

    // AND mask (all zeros = fully opaque)
    for (let i = 0; i < maskSize; i++) {
      buf[offset++] = 0;
    }

    return { size, data: buf };
  });

  // ICO header
  const headerSize = 6 + images.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);              // Reserved
  header.writeUInt16LE(1, 2);              // Type (1 = ICO)
  header.writeUInt16LE(images.length, 4);  // Count

  let dataOffset = headerSize;
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const entryOffset = 6 + i * 16;
    header[entryOffset]     = img.size >= 256 ? 0 : img.size; // Width
    header[entryOffset + 1] = img.size >= 256 ? 0 : img.size; // Height
    header[entryOffset + 2] = 0;       // Color palette
    header[entryOffset + 3] = 0;       // Reserved
    header.writeUInt16LE(1, entryOffset + 4);  // Color planes
    header.writeUInt16LE(32, entryOffset + 6); // Bits per pixel
    header.writeUInt32LE(img.data.length, entryOffset + 8);  // Size
    header.writeUInt32LE(dataOffset, entryOffset + 12);      // Offset
    dataOffset += img.data.length;
  }

  return Buffer.concat([header, ...images.map(img => img.data)]);
}

// Generate
const ico = createICO([16, 32, 48, 256]);

// Save to multiple locations
const electronDir = path.resolve(__dirname);
const publicDir = path.resolve(__dirname, "..", "frontend", "public");

fs.writeFileSync(path.join(electronDir, "icon.ico"), ico);
fs.writeFileSync(path.join(publicDir, "favicon.ico"), ico);

console.log("Generated:");
console.log(`  ${path.join(electronDir, "icon.ico")} (${ico.length} bytes)`);
console.log(`  ${path.join(publicDir, "favicon.ico")} (${ico.length} bytes)`);

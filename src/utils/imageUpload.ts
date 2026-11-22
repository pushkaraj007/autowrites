/**
 * Image & Diagram Compression and Upload utilities for Firestore.
 * Firestore has a strict 1,048,576 byte (1.00 MB) document limit.
 * This utility ensures diagrams uploaded from device are optimized for high clarity
 * while strictly staying safely beneath Firestore's 1MB ceiling.
 */

export const FIRESTORE_MAX_DOC_BYTES = 1048576; // 1 MB per document limit
export const FIRESTORE_SAFE_DOC_BYTES = 256000; // 250 KB target per Section 6
export const FIREBASE_FREE_TIER_TOTAL_BYTES = 1073741824; // 1,024 MB (1.0 GB Spark Free Tier)

export interface ProcessedImage {
  dataUrl: string;
  sizeBytes: number;
  sizeKb: number;
  width: number;
  height: number;
  name: string;
  mimeType: string;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function computeDataUrlBytes(dataUrl: string): number {
  const commaIndex = dataUrl.indexOf(',');
  if (commaIndex === -1) return dataUrl.length;
  const base64Str = dataUrl.slice(commaIndex + 1);
  return Math.ceil(base64Str.length * 0.75);
}

/**
 * Reads a File from device and compresses raster images to WebP/JPEG
 * while preserving SVG vector diagrams intact.
 */
export async function processDeviceImage(
  file: File,
  maxDimension = 1800,
  initialQuality = 0.85,
): Promise<ProcessedImage> {
  const fileName = file.name;
  const isSvg = file.type === 'image/svg+xml' || fileName.toLowerCase().endsWith('.svg');

  // Handle SVG vector diagrams
  if (isSvg) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const rawText = String(reader.result || '');
        const text = rawText
          .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
          .replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, '')
          .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
          .replace(/javascript:/gi, '');
        // encode SVG safely as data URI
        const encoded = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
        const sizeBytes = encoded.length;
        if (sizeBytes > FIRESTORE_MAX_DOC_BYTES - 20000) {
          reject(
            new Error(
              `SVG diagram is ${formatBytes(sizeBytes)}, which exceeds Firestore's 1MB limit. Please simplify the diagram.`,
            ),
          );
          return;
        }
        resolve({
          dataUrl: encoded,
          sizeBytes,
          sizeKb: Math.round(sizeBytes / 1024),
          width: 1200,
          height: 800,
          name: fileName,
          mimeType: 'image/svg+xml',
        });
      };
      reader.onerror = () => reject(new Error('Failed to read SVG file.'));
      reader.readAsText(file);
    });
  }

  // Handle Raster Images (PNG, JPG, WebP, GIF, etc.)
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const rawDataUrl = reader.result as string;
      const img = new Image();

      img.onload = () => {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;

        // If dimensions exceed maxDimension, scale proportionally while preserving aspect ratio
        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas 2D context is not available.'));
          return;
        }

        // Draw image onto canvas
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        // Try WebP first, fallback to JPEG
        let dataUrl = canvas.toDataURL('image/webp', initialQuality);
        if (!dataUrl.startsWith('data:image/webp')) {
          dataUrl = canvas.toDataURL('image/jpeg', initialQuality);
        }

        let sizeBytes = computeDataUrlBytes(dataUrl);

        // If size is above 250KB (Section 6 requirement), iteratively scale down dimensions and quality
        let currentQuality = 0.82;
        let currentScale = Math.min(maxDimension, 1200);

        while (sizeBytes > FIRESTORE_SAFE_DOC_BYTES && currentScale >= 400) {
          currentScale = Math.round(currentScale * 0.85);
          currentQuality = Math.max(0.55, currentQuality - 0.08);

          const sW = Math.round((width * currentScale) / Math.max(width, height));
          const sH = Math.round((height * currentScale) / Math.max(width, height));
          canvas.width = sW;
          canvas.height = sH;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, sW, sH);
          ctx.drawImage(img, 0, 0, sW, sH);

          dataUrl = canvas.toDataURL('image/webp', currentQuality);
          sizeBytes = computeDataUrlBytes(dataUrl);
          width = sW;
          height = sH;
        }

        if (sizeBytes > FIRESTORE_MAX_DOC_BYTES) {
          reject(
            new Error(
              `Compressed image size (${formatBytes(sizeBytes)}) exceeds Firestore limits. Please crop or reduce resolution.`,
            ),
          );
          return;
        }

        resolve({
          dataUrl,
          sizeBytes,
          sizeKb: Math.round(sizeBytes / 1024),
          width,
          height,
          name: fileName,
          mimeType: dataUrl.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg',
        });
      };

      img.onerror = () => reject(new Error('Invalid image file or format.'));
      img.src = rawDataUrl;
    };

    reader.onerror = () => reject(new Error('Failed to read file from device.'));
    reader.readAsDataURL(file);
  });
}

// Media types the app may upload, and a quick check of a file's first bytes.
// The worker's ffprobe check is the real judge; this only rejects obvious mismatches early.

export type MediaType = 'photo' | 'video' | 'voice';

export const ALLOWED_MIME: Record<MediaType, string[]> = {
  photo: ['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp'],
  video: ['video/mp4', 'video/quicktime', 'video/3gpp', 'video/webm'],
  voice: ['audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/ogg', 'audio/webm', 'audio/3gpp', 'audio/amr'],
};

/** Final formats after processing. */
export const OUTPUT: Record<MediaType, { ext: string; mime: string }> = {
  photo: { ext: 'jpg', mime: 'image/jpeg' },
  video: { ext: 'mp4', mime: 'video/mp4' },
  voice: { ext: 'm4a', mime: 'audio/mp4' },
};

export function looksLike(type: MediaType, head: Buffer): boolean {
  const ascii = (start: number, end: number) => head.subarray(start, end).toString('latin1');
  const isFtyp = head.length >= 12 && ascii(4, 8) === 'ftyp';
  const isEbml = head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3; // WebM / Matroska
  switch (type) {
    case 'photo':
      return (
        (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) || // JPEG
        ascii(1, 4) === 'PNG' ||
        (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') ||
        (isFtyp && /^(heic|heix|mif1|msf1|heif)$/.test(ascii(8, 12)))
      );
    case 'video':
      return isFtyp || isEbml;
    case 'voice':
      return (
        isFtyp || // M4A / 3GP
        isEbml ||
        ascii(0, 3) === 'ID3' ||
        (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) || // MP3 / AAC ADTS frame
        ascii(0, 4) === 'OggS' ||
        ascii(0, 5) === '#!AMR'
      );
  }
}

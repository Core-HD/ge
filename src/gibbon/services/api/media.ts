
import { API_BASE_URL } from '../../config';
import { apiRequest } from './client';
import { useAuthStore } from '../../store/authStore';

interface UploadInit {
  id: string;
  upload_url: string | null;
  method: string;
  headers: Record<string, string>;
  multipart: boolean;
  part_size_bytes: number | null;
  expires_in?: number;
  upload_id?: string;
}

interface MultipartPart {
  part_number: number;
  url: string;
}

interface MultipartCompletePart {
  part_number: number;
  etag: string;
}

const MB = 1024 * 1024;

const MAX_BYTES: Record<string, number> = {
  // Images
  'image/jpeg': 10 * MB,
  'image/png': 10 * MB,
  'image/webp': 10 * MB,
  'image/gif': 10 * MB,

  // Videos
  'video/mp4': 100 * MB,
  'video/webm': 100 * MB,

  // Audio
  'audio/mpeg': 25 * MB,
  'audio/ogg': 25 * MB,
  'audio/wav': 25 * MB,
  'audio/mp4': 25 * MB,

  // Documents
  'application/pdf': 25 * MB,
  'application/zip': 25 * MB,
};

// MIME по расширению файла
const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',

  mp4: 'video/mp4',
  webm: 'video/webm',

  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',

  pdf: 'application/pdf',
  zip: 'application/zip',
};

function getFileExtension(file: File): string {
  return file.name.split('.').pop()?.toLowerCase() ?? '';
}

/**
 * Определяет MIME файла.
 *
 * ZIP определяем по расширению, потому что браузеры
 * могут возвращать для него пустой или нестандартный MIME.
 */
function normalizedType(file: File): string {
  const extension = getFileExtension(file);

  // ZIP всегда отправляем как application/zip
  if (extension === 'zip') {
    return 'application/zip';
  }

const browserType = file?.type
  ?.split(';')[0]
  ?.trim()
  .toLowerCase() ?? '';


  // Если браузер сообщил MIME, используем его
  if (browserType) {
    return browserType;
  }

  // Если MIME пустой, определяем по расширению
  return MIME_BY_EXTENSION[extension] ?? 'application/octet-stream';
}

/**
 * Загрузка непосредственно в S3.
 */
async function s3Fetch(
  url: string,
  init: RequestInit,
): Promise<Response> {
  const response = await fetch(url, init);

  if (!response.ok) {
    const responseText = await response.text().catch(() => '');

    console.error('[MEDIA UPLOAD] S3 error:', {
      status: response.status,
      response: responseText,
    });

    throw new Error(`STORAGE_${response.status}`);
  }

  return response;
}

/**
 * Загрузка аватара.
 */
export async function uploadAvatar(
  file: File,
  token: string,
): Promise<string> {
  const mediaId = await uploadMediaFile(file, 'avatar', token);

  await apiRequest(
    `/api/v1/media/avatar?media_id=${encodeURIComponent(mediaId)}`,
    {
      method: 'PUT',
      token,
    },
  );

  return mediaId;
}

/**
 * Получение URL аватара пользователя.
 */
export async function getAvatarUrl(
  userId: number,
  token: string | null,
): Promise<string | null> {
  try {
    const result = await apiRequest(
      `/api/v1/media/avatar/${userId}`,
      {
        token,
      },
    ) as { avatar_url: string };

    return result.avatar_url;
  } catch {
    return null;
  }
}

/**
 * Удаление аватара.
 */
export async function removeAvatar(
  token: string | null,
): Promise<void> {
  await apiRequest(
    '/api/v1/media/avatar',
    {
      method: 'DELETE',
      token,
    },
  );
}

/**
 * Основная функция загрузки файла.
 *
 * Этапы:
 * 1. Проверка файла.
 * 2. Запрос upload-init.
 * 3. Загрузка файла в S3.
 * 4. Запрос upload-complete.
 */
export async function uploadMediaFile(
  file: File,
  purpose: 'avatar' | 'attachment' = 'attachment',
  token = useAuthStore.getState().token ?? '',
  onProgress?: (progress: number) => void,
): Promise<string> {
  const contentType = normalizedType(file);
  const maxBytes = MAX_BYTES[contentType];

  console.log('[MEDIA UPLOAD] Starting:', {
    filename: file.name,
    browserType: file.type,
    contentType,
    size: file.size,
    purpose,
  });

  // Проверка MIME
  if (!maxBytes) {
    throw new Error(
      `UNSUPPORTED_FILE_TYPE: ${contentType}`,
    );
  }

  // Проверка размера
  if (file.size <= 0) {
    throw new Error('EMPTY_FILE');
  }

  if (file.size > maxBytes) {
    throw new Error('FILE_TOO_LARGE');
  }

  // Аватар должен быть изображением
  if (
    purpose === 'avatar' &&
    !contentType.startsWith('image/')
  ) {
    throw new Error('AVATAR_MUST_BE_IMAGE');
  }

  // --------------------------------------------------
  // 1. UPLOAD INIT
  // --------------------------------------------------

  console.log('[MEDIA UPLOAD] Requesting upload-init');

  const init = await apiRequest(
    '/api/v1/media/upload-init',
    {
      method: 'POST',
      token,
      body: {
        filename: file.name,
        content_type: contentType,
        size_bytes: file.size,
        purpose,
      },
    },
  ) as UploadInit;

  console.log('[MEDIA UPLOAD] Init response:', init);

  if (!init.id) {
    throw new Error('MEDIA_ID_MISSING');
  }

  // --------------------------------------------------
  // 2. MULTIPART UPLOAD
  // --------------------------------------------------

  if (init.multipart) {
    const partSize = init.part_size_bytes;

    if (!partSize || partSize <= 0) {
      throw new Error('PART_SIZE_MISSING');
    }

    const count = Math.ceil(file.size / partSize);

    const partNumbers = Array.from(
      { length: count },
      (_, index) => index + 1,
    );

    console.log('[MEDIA UPLOAD] Multipart:', {
      mediaId: init.id,
      count,
      partSize,
    });

    // Получаем подписанные URL частей
    const signed = await apiRequest(
      `/api/v1/media/${init.id}/multipart/parts`,
      {
        method: 'POST',
        token,
        body: partNumbers,
      },
    ) as {
      parts: MultipartPart[];
    };

    const parts = [...signed.parts].sort(
      (a, b) => a.part_number - b.part_number,
    );

    const completed: MultipartCompletePart[] = [];

    // Загружаем части последовательно
    for (const part of parts) {
      const start = (part.part_number - 1) * partSize;
      const end = Math.min(start + partSize, file.size);

      const chunk = file.slice(start, end);

      console.log('[MEDIA UPLOAD] Uploading part:', {
        partNumber: part.part_number,
        size: chunk.size,
      });

      const response = await s3Fetch(
        part.url,
        {
          method: 'PUT',
          body: chunk,
        },
      );

      const etag = response.headers
        .get('ETag')
        ?.replace(/^"|"$/g, '');

      if (!etag) {
        throw new Error('S3_ETAG_MISSING');
      }

      completed.push({
        part_number: part.part_number,
        etag,
      });

      onProgress?.(
        Math.round(
          (completed.length / count) * 85,
        ),
      );
    }

    // Завершаем multipart
    console.log('[MEDIA UPLOAD] Completing multipart');

    await apiRequest(
      `/api/v1/media/${init.id}/multipart/complete`,
      {
        method: 'POST',
        token,
        body: {
          parts: completed,
        },
      },
    );

    onProgress?.(100);

    console.log('[MEDIA UPLOAD] Multipart completed:', init.id);

    return init.id;
  }

  // --------------------------------------------------
  // 3. STANDARD S3 UPLOAD
  // --------------------------------------------------

  if (!init.upload_url) {
    throw new Error('UPLOAD_URL_MISSING');
  }

  const form = new FormData();

  Object.entries(init.headers).forEach(
    ([key, value]) => {
      form.append(key, value);
    },
  );

  form.append('file', file);

  console.log('[MEDIA UPLOAD] Uploading to S3:', {
    filename: file.name,
    contentType,
    method: init.method,
  });

  await s3Fetch(
    init.upload_url,
    {
      method: 'POST',
      body: form,
    },
  );

  onProgress?.(85);

  console.log('[MEDIA UPLOAD] S3 upload completed');

  // --------------------------------------------------
  // 4. UPLOAD COMPLETE
  // --------------------------------------------------

  console.log('[MEDIA UPLOAD] Requesting upload-complete');

  await apiRequest(
    `/api/v1/media/${init.id}/complete`,
    {
      method: 'POST',
      token,
    },
  );

  onProgress?.(100);

  console.log('[MEDIA UPLOAD] Upload completed:', init.id);

  return init.id;
}

/**
 * Упрощённая функция загрузки вложения.
 */
export const uploadMedia = (
  file: File,
  token: string,
  onProgress?: (progress: number) => void,
) => {
  return uploadMediaFile(
    file,
    'attachment',
    token,
    onProgress,
  );
};

/**
 * Загрузка нескольких файлов.
 */
export async function uploadMediaFiles(
  files: File[],
  token: string,
  onProgress?: (fileIndex: number, progress: number) => void,
): Promise<string[]> {
  return Promise.all(
    files.map((file, index) =>
      uploadMediaFile(
        file,
        'attachment',
        token,
        (progress) => {
          onProgress?.(index, progress);
        },
      ),
    ),
  );
}

/**
 * Отправка сообщения с загруженными вложениями.
 */
export async function sendUploadedMessage(
  token: string,
  chatId: string,
  content: string,
  attachmentIds: string[],
  replyToId: string | null,
) {
  const { parseMessage } = await import('./parsers');

  const payload = await apiRequest(
    `/api/v1/messages/${chatId}/send-message/`,
    {
      method: 'POST',
      token,
      body: {
        content,
        attachment_ids: attachmentIds,
        reply_to_id: replyToId,
      },
    },
  );

  return parseMessage(payload);
}

/**
 * Получение URL медиа.
 */
export async function fetchMediaUrl(
  mediaId: string,
  preview = false,
): Promise<string> {
  const token = useAuthStore.getState().token;

  const result = await apiRequest(
    `/api/v1/media/${mediaId}/${preview ? 'preview-url' : 'url'}`,
    {
      token,
    },
  ) as {
    download_url: string;
  };

  return result.download_url;
}

/**
 * Получение URL превью.
 */
export async function fetchMediaPreview(
  mediaId: string,
): Promise<string> {
  return fetchMediaUrl(mediaId, true);
}

export { API_BASE_URL };

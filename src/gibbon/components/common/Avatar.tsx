
import { useEffect, useState } from 'react';
import { fetchMediaPreview, getAvatarUrl } from '../../services/api/media';
import { useAuthStore } from '../../store/authStore';
import { initialsOf } from '../../utils/format';
import type { UserStatus } from '../../types/api';

interface AvatarProps {
  name: string;
  size?: number;
  status?: UserStatus | null;
  imageUrl?: string | null;
  avatarMediaId?: string | null;
  userId?: number;
}

const hues = [
  '#19c982',
  '#b9f77c',
  '#0e8a5b',
  '#7fd6b0',
  '#d9e86b',
  '#4fb89a',
];

const urlCache = new Map<string, string | null>();

function hueFor(name: string): string {
  const sum = [...name].reduce(
    (total, char) => total + char.charCodeAt(0),
    0
  );

  return hues[sum % hues.length] ?? hues[0]!;
}

export function Avatar({
  name,
  size = 40,
  status = null,
  imageUrl = null,
  avatarMediaId = null,
  userId,
}: AvatarProps) {
  const token = useAuthStore((state) => state.token);

  const cacheKey = avatarMediaId
    ? `media:${avatarMediaId}`
    : userId !== undefined
      ? `user:${userId}:${token ?? ''}`
      : null;

  const [loaded, setLoaded] = useState<{
    key: string;
    url: string | null;
  } | null>(null);

  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    if (imageUrl || !cacheKey) {
      return () => {
        active = false;
      };
    }

    const cached = urlCache.get(cacheKey);

    if (urlCache.has(cacheKey)) {
      setLoaded({ key: cacheKey, url: cached ?? null });
      return () => {
        active = false;
      };
    }

    setLoaded(null);

    async function load() {
      try {
        const url = avatarMediaId
          ? await fetchMediaPreview(avatarMediaId)
          : userId !== undefined
            ? await getAvatarUrl(userId, token)
            : null;

        urlCache.set(cacheKey!, url);

        if (active) {
          setLoaded({ key: cacheKey!, url });
        }
      } catch {
        urlCache.set(cacheKey!, null);

        if (active) {
          setLoaded({ key: cacheKey!, url: null });
        }
      }
    }

    void load();

    return () => {
      active = false;
    };
  }, [imageUrl, cacheKey, avatarMediaId, userId, token]);

  const color = hueFor(name);

  const currentUrl = imageUrl ??
    (loaded?.key === cacheKey ? loaded.url : null);

  const displayUrl =
    currentUrl && brokenUrl !== currentUrl
      ? currentUrl
      : null;

  return (
    <span
      className="avatar"
      style={{ width: size, height: size }}
    >
      <span
        className="avatar__circle"
        style={{
          background: `linear-gradient(135deg, ${color}, #0a2016)`,
          fontSize: size * 0.36,
        }}
      >
        {displayUrl ? (
          <img
            key={displayUrl}
            className="avatar__photo"
            src={displayUrl}
            alt={name}
            loading="lazy"
            onError={() => setBrokenUrl(displayUrl)}
          />
        ) : (
          initialsOf(name)
        )}
      </span>

      {status && (
        <span
          className={`avatar__status avatar__status--${status}`}
          aria-label={status === 'online' ? 'В сети' : 'Не в сети'}
        />
      )}
    </span>
  );
}

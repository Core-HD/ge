
import { Fragment, useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { Avatar } from '../common/Avatar';
import { useUserProfile } from '../../hooks/useUserProfile';
import { fetchUserProfile } from '../../services/api/profile';
import type { UserProfile } from '../../services/api/profile';
import type { UserStatus } from '../../types/api';
import { getAvatarUrl } from '../../services/api/media';
import { useAuthStore } from '../../store/authStore';

interface DetailRow {
  label: string;
  value: string;
}

function formatBirthday(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value;
}

function profileRows(profile: UserProfile): DetailRow[] {
  const rows: DetailRow[] = [];

  if (profile.email) {
    rows.push({ label: 'Email', value: profile.email });
  }

  if (profile.bio) {
    rows.push({ label: 'О себе', value: profile.bio });
  }

  if (profile.birthday) {
    rows.push({
      label: 'День рождения',
      value: formatBirthday(profile.birthday),
    });
  }

  return rows;
}

interface UserProfileBodyProps {
  username: string;
  fallbackName: string;
  status?: UserStatus | null;
}

const avatarViewerBackdrop: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 10000,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
  background: 'rgba(0, 0, 0, 0.82)',
  backdropFilter: 'blur(8px)',
};

const avatarViewerImage: CSSProperties = {
  display: 'block',
  maxWidth: 'min(90vw, 700px)',
  maxHeight: '85vh',
  objectFit: 'contain',
  borderRadius: 16,
  boxShadow: '0 12px 60px rgba(0, 0, 0, 0.45)',
};

const avatarViewerClose: CSSProperties = {
  position: 'absolute',
  top: 20,
  right: 24,
  width: 42,
  height: 42,
  border: 'none',
  borderRadius: '50%',
  background: 'rgba(255,255,255,0.16)',
  color: '#fff',
  fontSize: 28,
  lineHeight: 1,
  cursor: 'pointer',
};

export function UserProfileBody({
  username,
  fallbackName,
  status = null,
}: UserProfileBodyProps) {
  const { profile, error } = useUserProfile(username);

  const token = useAuthStore((state) => state.token);
  const myId = useAuthStore((state) => state.user?.id ?? null);

  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [avatarPreviewOpen, setAvatarPreviewOpen] = useState(false);

  const name = profile?.name ?? fallbackName;
  const rows = profile ? profileRows(profile) : [];

  useEffect(() => {
    let active = true;

    setAvatarUrl(null);

    if (
      profile?.avatar_media_id &&
      profile.avatar_media_id !== '__mine__'
    ) {
      fetchUserProfile(username, token)
        .then(async (fullProfile) => {
          if (!active) return;

          const id = fullProfile.user_id;

          if (!Number.isSafeInteger(id) || id <= 0) return;

          const url = await getAvatarUrl(id, token);

          if (active) {
            setAvatarUrl(url);
          }
        })
        .catch(() => {
          if (active) setAvatarUrl(null);
        });
    } else if (profile?.avatar_media_id && myId !== null) {
      getAvatarUrl(myId, token)
        .then((url) => {
          if (active) setAvatarUrl(url);
        })
        .catch(() => {
          if (active) setAvatarUrl(null);
        });
    }

    return () => {
      active = false;
    };
  }, [myId, profile?.avatar_media_id, token, username]);

  useEffect(() => {
    if (!avatarPreviewOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAvatarPreviewOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [avatarPreviewOpen]);

  return (
    <>
      <div className="profile-dialog__hero">
        <button
          type="button"
          onClick={() => setAvatarPreviewOpen(true)}
          aria-label="Открыть аватар"
          title="Увеличить аватар"
          style={{
            display: 'inline-flex',
            padding: 0,
            border: 0,
            borderRadius: '50%',
            background: 'transparent',
            cursor: 'pointer',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              borderRadius: '50%',
              transition: 'transform 180ms ease',
            }}
            onMouseEnter={(event) => {
              event.currentTarget.style.transform = 'scale(1.07)';
            }}
            onMouseLeave={(event) => {
              event.currentTarget.style.transform = 'scale(1)';
            }}
          >
            <Avatar
              name={name}
              size={72}
              status={status}
              imageUrl={avatarUrl}
            />
          </span>
        </button>

        <h3>{name}</h3>
        <span className="muted">@{username}</span>
      </div>

      {error && <p className="field-error">{error}</p>}

      {!profile && !error && (
        <p className="muted">Загрузка...</p>
      )}

      {rows.length > 0 && (
        <dl className="profile-dialog__details">
          {rows.map((row) => (
            <Fragment key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </Fragment>
          ))}
        </dl>
      )}

      {avatarPreviewOpen && (
        <div
          style={avatarViewerBackdrop}
          onClick={() => setAvatarPreviewOpen(false)}
          role="presentation"
        >
          <button
            type="button"
            style={avatarViewerClose}
            onClick={() => setAvatarPreviewOpen(false)}
            aria-label="Закрыть просмотр аватара"
          >
            ×
          </button>

          <div
            onClick={(event) => event.stopPropagation()}
            role="presentation"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {avatarUrl ? (
              <img
                src={avatarUrl}
                alt={`Аватар ${name}`}
                style={avatarViewerImage}
              />
            ) : (
              <Avatar
                name={name}
                size={240}
                imageUrl={null}
              />
            )}
          </div>
        </div>
      )}
    </>
  );
}

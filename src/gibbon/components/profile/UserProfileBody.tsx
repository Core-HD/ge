import { Fragment, useEffect, useState } from 'react';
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
  if (profile.email) rows.push({ label: 'Email', value: profile.email });
  if (profile.bio) rows.push({ label: 'О себе', value: profile.bio });
  if (profile.birthday) rows.push({ label: 'День рождения', value: formatBirthday(profile.birthday) });
  return rows;
}

interface UserProfileBodyProps {
  username: string;
  fallbackName: string;
  status?: UserStatus | null;
}

export function UserProfileBody({ username, fallbackName, status = null }: UserProfileBodyProps) {
  const { profile, error } = useUserProfile(username);
  const token = useAuthStore((state) => state.token);
  const myId = useAuthStore((state) => state.user?.id ?? null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const name = profile?.name ?? fallbackName;
  const rows = profile ? profileRows(profile) : [];

  useEffect(() => {
    let active = true;
    setAvatarUrl(null);
    if (profile?.avatar_media_id && profile.avatar_media_id !== '__mine__') {
      fetchUserProfile(username, token).then(async (fullProfile) => {
        if (!active) return;
        const id = fullProfile.user_id;
        if (!Number.isSafeInteger(id) || id <= 0) return;
        const url = await getAvatarUrl(id, token);
        if (active) setAvatarUrl(url);
      });
    } else if (profile?.avatar_media_id && myId !== null) {
      getAvatarUrl(myId, token).then((url) => { if (active) setAvatarUrl(url); });
    }
    return () => { active = false; };
  }, [myId, profile?.avatar_media_id, token, username]);

  return (
    <>
      <div className="profile-dialog__hero">
        <Avatar name={name} size={72} status={status} imageUrl={avatarUrl} />
        <h3>{name}</h3>
        <span className="muted">@{username}</span>
      </div>

      {error && <p className="field-error">{error}</p>}
      {!profile && !error && <p className="muted">Загрузка...</p>}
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
    </>
  );
}

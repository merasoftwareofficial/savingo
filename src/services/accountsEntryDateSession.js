let sessionBackDateMs = null;

export const getSessionBackDate = () => {
  if (sessionBackDateMs === null || !Number.isFinite(sessionBackDateMs)) {
    return null;
  }
  return new Date(sessionBackDateMs);
};

export const setSessionBackDate = value => {
  const date = value instanceof Date ? value : new Date(value);
  const ms = date?.getTime?.();
  if (!Number.isFinite(ms)) {
    return null;
  }
  sessionBackDateMs = ms;
  return new Date(ms);
};

export const clearSessionBackDate = () => {
  sessionBackDateMs = null;
};

export function isRootMountReadOnly(mountInfo) {
  if (typeof mountInfo !== 'string') return false;
  for (const line of mountInfo.split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields.length >= 7 && fields[4] === '/') {
      return fields[5].split(',').includes('ro');
    }
  }
  return false;
}

export function afterReadOnlyRootCheck(mountInfo, probe) {
  if (!isRootMountReadOnly(mountInfo)) return { checked: false, result: false };
  return { checked: true, result: probe() === true };
}

export function isRootMountReadOnly(mountInfo) {
  if (typeof mountInfo !== 'string') return false;
  let rootOptions;
  for (const line of mountInfo.split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields[4] === '/') {
      if (fields.length < 7 || rootOptions !== undefined) return false;
      rootOptions = fields[5];
    }
  }
  if (rootOptions !== undefined) {
    return rootOptions.split(',').includes('ro');
  }
  return false;
}

export function afterReadOnlyRootCheck(mountInfo, probe) {
  if (!isRootMountReadOnly(mountInfo)) return { checked: false, result: false };
  return { checked: true, result: probe() === true };
}

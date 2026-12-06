export function isRootMountReadOnly(mountInfo) {
  if (typeof mountInfo !== 'string') return false;
  let rootOptions;
  for (const line of mountInfo.split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields[4] === '/') {
      const separator = fields.indexOf('-', 6);
      const mountOptions = fields[5]?.split(',');
      const validRow = fields.length >= 10
        && /^\d+$/.test(fields[0])
        && /^\d+$/.test(fields[1])
        && /^\d+:\d+$/.test(fields[2])
        && fields[3].length > 0
        && fields[4] === '/'
        && mountOptions?.length > 0
        && mountOptions.every(option => option.length > 0)
        && mountOptions.some(option => option === 'ro' || option === 'rw')
        && !(mountOptions.includes('ro') && mountOptions.includes('rw'))
        && separator >= 6
        && separator + 3 === fields.length - 1
        && fields.slice(separator + 1).every(value => value.length > 0)
        && fields[separator + 3].split(',').every(option => option.length > 0);
      if (!validRow || rootOptions !== undefined) return false;
      rootOptions = mountOptions.join(',');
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

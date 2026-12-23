// The Node 20-compatible release exposes this method through CommonJS.
declare module 'fs-native-extensions' {
  const locks: { tryLock(fd: number): boolean };
  export default locks;
}

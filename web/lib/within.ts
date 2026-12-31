/** `read`, or a failure once `ms` have passed. A read that ends later is not waited for, and its end is ignored. */
export async function within<T>(ms: number, read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms); });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

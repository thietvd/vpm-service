/** Cho kiểm thử quyết định thời điểm hoàn tất từng GET/PUT. */
export function createDeferred<T>() {
  return Promise.withResolvers<T>();
}

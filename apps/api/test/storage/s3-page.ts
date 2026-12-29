export const S3_MODIFIED_AT = '2026-12-20T01:02:03.000Z';

/** Một trang trả lời của `ListObjectsV2`. `dirs` là khóa thư mục có "/" ở cuối; `next` là mã trang sau. */
export function s3Page(
  keys: readonly string[],
  { dirs = [], next }: { dirs?: readonly string[]; next?: string } = {},
): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
    `<KeyCount>${keys.length + dirs.length}</KeyCount><MaxKeys>1000</MaxKeys>`,
    `<IsTruncated>${next !== undefined}</IsTruncated>`,
    next === undefined ? '' : `<NextContinuationToken>${next}</NextContinuationToken>`,
    ...keys.map(
      (key) =>
        `<Contents><Key>${key}</Key><LastModified>${S3_MODIFIED_AT}</LastModified><Size>1</Size></Contents>`,
    ),
    ...dirs.map((dir) => `<CommonPrefixes><Prefix>${dir}</Prefix></CommonPrefixes>`),
    '</ListBucketResult>',
  ].join('');
}

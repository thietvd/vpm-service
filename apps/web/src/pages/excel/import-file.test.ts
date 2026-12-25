import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { checkImportFile, snapshotImportFile, type ImportFileProblem } from './import-file';

const TEN_MB = 10_485_760;
const makeFile = (name: string, bytes: number) => new File([new Uint8Array(bytes)], name);

describe('14-R7: checkImportFile', () => {
  it.each<[string, string, number, ImportFileProblem | null]>([
    ['đuôi thường', 'a.xlsx', 1, null],
    ['đuôi viết hoa', 'A.XLSX', 1, null],
    ['.xls', 'a.xls', 1, 'extension'],
    ['.csv', 'a.csv', 1, 'extension'],
    ['.xlsx không ở cuối tên', 'a.xlsx.csv', 1, 'extension'],
    ['0 byte', 'a.xlsx', 0, 'empty'],
    ['đúng 10 MB', 'a.xlsx', TEN_MB, null],
    ['hơn 10 MB một byte', 'a.xlsx', TEN_MB + 1, 'size'],
  ])('14-R7: %s', (_name, fileName, bytes, expected) => {
    expectSafe(checkImportFile(makeFile(fileName, bytes)) === expected, 'Phân loại tệp phải đúng');
  });
});

describe('14-R8: snapshotImportFile', () => {
  /** Tệp trên đĩa bị sửa ngay sau lần đọc đầu. */
  function makeChangingFile() {
    const file = new File(['ban-dau'], 'tep-mau.xlsx');
    let reads = 0;
    file.arrayBuffer = () => {
      reads += 1;
      return new Response(reads === 1 ? 'ban-dau' : 'da-bi-sua').arrayBuffer();
    };
    return { file, reads: () => reads };
  }

  it('14-R8: bản chép giữ tên và byte lúc chép, không đọc lại tệp gốc', async () => {
    const { file, reads } = makeChangingFile();
    const copy = await snapshotImportFile(file);
    expectSafe(copy.name === 'tep-mau.xlsx', 'Bản chép phải giữ tên tệp');
    // Đọc hai lần: lượt chạy thử và lượt nhập thật cùng dùng một bản chép.
    for (let round = 0; round < 2; round += 1) {
      const text = new TextDecoder().decode(await copy.arrayBuffer());
      expectSafe(text === 'ban-dau', 'Bản chép phải giữ nguyên byte lúc chép');
    }
    expectSafe(reads() === 1, 'Chỉ được đọc tệp gốc một lần');
  });

  it('14-R8: [Ca thêm] bản chép mang kiểu của tệp .xlsx', async () => {
    const copy = await snapshotImportFile(makeChangingFile().file);
    expectSafe(
      copy.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Kiểu tệp phải là .xlsx',
    );
  });

  it('14-R8: [Ca thêm] không đọc được tệp thì ném lỗi ra ngoài', async () => {
    const file = new File(['x'], 'tep-mau.xlsx');
    const failure = new Error('x');
    file.arrayBuffer = () => Promise.reject(failure);
    const caught: unknown = await snapshotImportFile(file).then(
      () => null,
      (error: unknown) => error,
    );
    expectSafe(caught === failure, 'Phải ném đúng lỗi đọc');
  });
});

import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { useReturnFocus } from './useReturnFocus';

/** Mỗi lượt mở dựng một hộp mới, như `CalendarsPage` dùng `key` theo lượt. */
function Harness({ openSeq }: { openSeq: number | null }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useReturnFocus(openSeq, headingRef);
  return (
    <>
      <h1 ref={headingRef} tabIndex={-1}>
        Tiêu đề
      </h1>
      <button type="button">Mở</button>
      {openSeq !== null ? (
        <div role="dialog" key={openSeq}>
          <button type="button">Trong hộp</button>
        </div>
      ) : null}
    </>
  );
}

describe('useReturnFocus', () => {
  afterEach(cleanup);

  it('#179-6: đóng hộp này và mở ngay hộp khác, đóng hộp sau thì vẫn về nút mở ban đầu', () => {
    const { rerender, getByText } = render(<Harness openSeq={null} />);
    const opener = getByText('Mở');
    opener.focus();
    rerender(<Harness openSeq={1} />);
    getByText('Trong hộp').focus();
    rerender(<Harness openSeq={2} />);
    getByText('Trong hộp').focus();
    rerender(<Harness openSeq={null} />);
    expectSafe(document.activeElement === opener, 'Tiêu điểm phải về nút mở ban đầu');
  });
});

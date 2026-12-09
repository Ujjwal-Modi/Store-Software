'use client';

import { useState } from 'react';

// Shows /public/teakay-logo.png. If the file is missing, shows the name in text.
export default function Logo({ big = false }) {
  const [ok, setOk] = useState(true);
  return (
    <span className={'logo' + (big ? ' big' : '')}>
      {ok ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src="/teakay-logo.png" alt="Teakay" onError={() => setOk(false)} />
      ) : (
        <span className="logo-text">TEAKAY</span>
      )}
    </span>
  );
}

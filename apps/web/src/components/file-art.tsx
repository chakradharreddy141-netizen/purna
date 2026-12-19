/** Decorative layered file cards in the empty drop zone. */
export function FileArt() {
  return (
    <svg className="file-art" viewBox="0 0 440 300" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="#f4a677" /><stop offset="1" stopColor="#ffe7b2" />
        </linearGradient>
        <linearGradient id="cardGloss" x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#fffdf7" />
          <stop offset="1" stopColor="#f6efe0" />
        </linearGradient>
        <pattern id="ledger" width="24" height="18" patternUnits="userSpaceOnUse">
          <path d="M0 18V0H24" stroke="#699687" strokeWidth="1.4" />
        </pattern>
      </defs>
      <g transform="rotate(-18 221 143)" stroke="#82c9b6" strokeOpacity=".32">
        <ellipse cx="220" cy="150" rx="214" ry="100" />
        <ellipse cx="220" cy="150" rx="201" ry="89" strokeDasharray="3 7" />
        <circle cx="422" cy="118" r="5" fill="#efb67d" stroke="none" />
        <circle cx="37" cy="202" r="4" fill="#b3eadc" stroke="none" />
      </g>
      <g className="sheet-left">
        <g transform="rotate(-19 151 164)">
          <rect x="74" y="75" width="138" height="170" rx="12" fill="#f8c69e" />
          <rect x="88" y="90" width="47" height="24" rx="5" fill="#934329" />
          <text x="97" y="107" fill="#fff" fontSize="14" fontWeight="bold">PDF</text>
          <path d="M92 135h70m-70 16h89m-89 16h64m-64 16h83m-83 16h68" stroke="#ab633d" strokeWidth="5" strokeLinecap="round" />
        </g>
      </g>
      <g className="sheet-right">
        <g transform="rotate(18 288 146)">
          <rect x="222" y="52" width="137" height="181" rx="12" fill="#b1dfc8" />
          <rect x="236" y="68" width="52" height="22" rx="5" fill="#1d6151" />
          <text x="245" y="83" fill="#ecfdf5" fontSize="12" fontWeight="bold">CSV</text>
          <rect x="236" y="101" width="108" height="112" fill="url(#ledger)" />
        </g>
      </g>
      <g className="sheet-center">
        <g transform="rotate(4 218 148)">
          <rect x="132" y="47" width="174" height="205" rx="14" fill="url(#cardGloss)" />
          <rect x="143" y="58" width="152" height="146" rx="6" fill="url(#sky)" />
          <circle cx="241" cy="103" r="25" fill="#fff4cf" />
          <path d="M143 148 183 95 245 183 295 130V200H143Z" fill="#c27353" />
          <path d="m143 171 62-50 28 14 34-24 28 20v71H143Z" fill="#527e71" />
          <path d="M143 158q42-7 74 16t78-7v31q0 6-6 6H149q-6 0-6-6Z" fill="#10493f" />
          <rect x="151" y="66" width="50" height="20" rx="5" fill="#103b35" fillOpacity=".82" />
          <text x="159" y="80" fill="#fffdf4" fontSize="11" fontWeight="bold">WEBP</text>
          <path d="M149 226h57m-57 9h35" stroke="#60776a" strokeWidth="4" strokeLinecap="round" />
          <circle cx="277" cy="228" r="8" fill="#ee9361" />
        </g>
      </g>
      <path d="M64 32v27M51 46h26M362 231v18m-9-9h18" stroke="#efddaa" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

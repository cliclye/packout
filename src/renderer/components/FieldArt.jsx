import React from 'react';

// Decorative field diagram. No match data is encoded in these paths.
export default function FieldArt() {
  return <svg className="field-art" viewBox="0 0 490 200" aria-hidden="true">
    <defs>
      <pattern id="grid-lines" width="20" height="20" patternUnits="userSpaceOnUse">
        <path d="M0 20V0H20" fill="none" stroke="#a6c5da" opacity=".27"/>
      </pattern>
    </defs>
    <g transform="translate(123 33) skewX(-34) scale(1 .7)" strokeLinejoin="round" fill="none">
      <rect y="9" width="350" height="190" fill="#0e1824" stroke="#587083"/>
      <rect width="350" height="190" fill="#253849" stroke="#8fa9bc" strokeWidth="2"/>
      <rect width="350" height="190" fill="url(#grid-lines)"/>
      {[0,1].map(i=><g key={i} transform={i ? 'translate(350 190) rotate(180)' : ''} stroke={i ? '#79b7ff' : '#ff906b'}>
        <path d="M0 0H60V190H0Z" fill="currentColor" fillOpacity=".12" color={i ? '#5ba5ff' : '#ff6838'}/>
        <path d="M0 56H22V134H0 M94 0V49H132V0 M94 190V141H132V190" strokeWidth="2"/>
        <path d="M42 21 Q72 25 75 70 T155 102 T268 166" strokeWidth="3" strokeDasharray="6 5"/>
        <circle cx="42" cy="21" r="5" fill="currentColor"/>
        <rect x="256" y="154" width="24" height="24" fill={i ? '#378fff' : '#ff6838'} strokeWidth="3"/>
        <rect x="260" y="145" width="18" height="22" fill="#1a2534" strokeWidth="2"/>
      </g>)}
      <path stroke="#b8c8d5" d="M175 0V190" strokeDasharray="5 4"/>
      <circle cx="175" cy="95" r="26" stroke="#a7bfd6"/>
    </g>
  </svg>;
}

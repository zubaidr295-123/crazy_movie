import React, { useEffect, useRef } from 'react';

const AdZone = ({ src, minHeight = '250px', label = 'ADVERTISEMENT' }) => {
  const containerRef = useRef(null);

  useEffect(() => {
    if (containerRef.current && !containerRef.current.firstChild) {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.referrerPolicy = 'no-referrer-when-downgrade';
      
      // Set empty settings object as required by the network script
      script.settings = {};

      containerRef.current.appendChild(script);
    }
  }, [src]);

  return (
    <div className="ad-zone-container my-4 text-center d-flex justify-content-center align-items-center flex-column">
      <div 
        ref={containerRef} 
        style={{ minHeight, display: 'flex', justifyContent: 'center', width: '100%' }}
      />
      {label && (
        <div className="small text-muted mt-1" style={{ fontSize: '10px', letterSpacing: '1px' }}>
          {label}
        </div>
      )}
    </div>
  );
};

export default AdZone;

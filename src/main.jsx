import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import 'bootstrap/dist/css/bootstrap.min.css'
import 'bootstrap-icons/font/bootstrap-icons.css'
import { initGA } from './services/analytics'

// Initialize Google Analytics (will only inject if VITE_GA_MEASUREMENT_ID is configured)
initGA(import.meta.env.VITE_GA_MEASUREMENT_ID);

// Global Scroll Reveal Observer
const revealObserver = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    if (entry.isIntersecting) {
      entry.target.classList.add('visible');
    }
  });
}, { threshold: 0.1 });

// Initialize observer once DOM is ready
setTimeout(() => {
  document.querySelectorAll('.reveal').forEach((el) => revealObserver.observe(el));
}, 1000);

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

import './globals.css';

export const metadata = {
  title: 'Teakay Stock Register',
  description: 'Scan barcodes to record stock in and stock out, with live balances.',
};

export const viewport = { width: 'device-width', initialScale: 1, themeColor: '#BF0006' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <link rel="icon" href="/teakay-logo.png" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Anton&family=Work+Sans:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}

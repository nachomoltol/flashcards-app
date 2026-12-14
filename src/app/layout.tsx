import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { ServiceWorkerRegister } from "@/components/pwa/ServiceWorkerRegister";
import { NativeAppInit } from "@/components/native/NativeAppInit";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  themeColor: "#FFD700",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

const SITE_TITLE = "Flashmente | Flashcards y tests con IA desde tu PDF y apuntes";
const SITE_DESCRIPTION =
  "Sube tu PDF o apuntes y Flashmente crea flashcards, tests y simulacros fieles a tu temario, con repaso espaciado. Gratis para empezar, con anuncios.";

export const metadata: Metadata = {
  metadataBase: new URL("https://www.flashmente.com"),
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  // Cada página apunta a su propia dirección (no todas a la portada)
  alternates: { canonical: "./" },
  openGraph: {
    type: "website",
    siteName: "Flashmente",
    locale: "es_ES",
    title: SITE_TITLE,
    description:
      "Deja de hacer tarjetas a mano: convierte tu temario en flashcards, tests y simulacros en segundos. Ve al grano.",
    url: "https://www.flashmente.com/",
    images: [{ url: "/og-flashmente.jpg", width: 1200, height: 630, alt: "Flashmente: ve al grano" }],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description:
      "Sube tu PDF o apuntes y estudia con flashcards, tests y simulacros fieles a tu temario, con repaso espaciado.",
    images: ["/og-flashmente.jpg"],
  },
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Flashmente",
    startupImage: "/icons/apple-touch-icon.png",
  },
  icons: {
    icon: [
      { url: "/icons/android-chrome-192x192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/android-chrome-512x512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [
      { url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" className="dark" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              try {
                const stored = localStorage.getItem('flashmente_theme');
                if (stored) {
                  const parsed = JSON.parse(stored);
                  if (parsed?.state?.theme === 'light') {
                    document.documentElement.classList.remove('dark');
                    document.documentElement.classList.add('light');
                    document.documentElement.setAttribute('data-theme', 'light');
                    document.documentElement.style.colorScheme = 'light';
                  }
                }
              } catch (e) {}
            `,
          }}
        />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <ServiceWorkerRegister />
        <NativeAppInit />
        {children}
      </body>
    </html>
  );
}

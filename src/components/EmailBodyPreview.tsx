interface EmailBodyPreviewProps {
  html: string;
}

// Gespeicherte Mail-HTMLs können nutzergesteuerte Werte enthalten. Das leere sandbox-Attribut
// verbietet Skripte, Formulare, Popups und den Zugriff auf die App-Origin.
export function EmailBodyPreview({ html }: EmailBodyPreviewProps) {
  return (
    <iframe
      title="E-Mail-Inhalt"
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={html}
      className="w-full h-96 border border-gray-200 rounded-lg bg-white"
    />
  );
}

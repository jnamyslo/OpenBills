import { Globe } from 'lucide-react';
import type { AttachmentEmbedMode } from '../../types';
import { getSection } from './sections';
import { useSectionForm } from './useSectionForm';
import { SaveBar } from './SaveBar';

const FIELDS = getSection('erechnung').fields;

const EMBED_MODE_OPTIONS: { value: AttachmentEmbedMode; label: string; description: string }[] = [
  {
    value: 'pages',
    label: 'Als Seiten anfügen (empfohlen)',
    description: 'PDF- und Bild-Anhänge werden als Seiten hinter die Rechnung gehängt. Word- und Textdateien gehen separat. Fremde PDFs sind meist nicht PDF/A-konform; die ZUGFeRD-Daten bleiben gültig, strenge PDF/A-Prüfer können das Gesamt-PDF aber beanstanden.',
  },
  {
    value: 'files',
    label: 'Als PDF-Dateianhänge einbetten (PDF/A-3)',
    description: 'Anhänge liegen unsichtbar im PDF und sind nur im Anhangs-Panel des PDF-Readers sichtbar.',
  },
];

export function ERechnungSection() {
  const form = useSectionForm(FIELDS);
  const { formData, setFormData } = form;
  const mode = formData.attachmentEmbedMode ?? 'pages';

  const handleSave = async () => {
    await form.save();
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 lg:p-6">
      <div className="flex items-center mb-4">
        <Globe className="h-5 w-5 text-primary-custom mr-2" />
        <h3 className="text-lg font-semibold text-gray-900">eRechnung Einstellungen</h3>
      </div>

      <div className="space-y-4">
        <div className="bg-primary-custom/10 border border-primary-custom/30 rounded-lg p-4">
          <h4 className="font-medium text-primary-custom mb-2">Unterstützte Formate</h4>
          <ul className="text-sm text-primary-custom space-y-1">
            <li>• <strong>PDF:</strong> Standard PDF-Format für beste Kompatibilität</li>
            <li>• <strong>XRechnung:</strong> Strukturierte XML-Rechnung</li>
          </ul>
        </div>

        <div>
          <h4 className="text-sm font-medium text-gray-900 mb-3">Anhänge in der E-Rechnung</h4>
          <div className="space-y-3">
            {EMBED_MODE_OPTIONS.map((option) => (
              <label key={option.value} className="flex items-start space-x-3 cursor-pointer">
                <input
                  type="radio"
                  name="attachmentEmbedMode"
                  value={option.value}
                  checked={mode === option.value}
                  onChange={() => setFormData((prev) => ({ ...prev, attachmentEmbedMode: option.value }))}
                  className="custom-radio"
                />
                <div>
                  <div className="text-sm font-medium text-gray-900">{option.label}</div>
                  <div className="text-xs text-gray-500">{option.description}</div>
                </div>
              </label>
            ))}
          </div>
          <p className="text-xs text-gray-500 mt-3">
            Gilt für alle Kunden mit der Option ‚Anhänge in die E-Rechnung einfügen‘.
          </p>
        </div>

        <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
          <h4 className="font-medium text-yellow-900 mb-2">Hinweise</h4>
          <p className="text-sm text-yellow-800">
            Die eRechnung wird ab dem 1. Januar 2025 für alle B2B-Transaktionen in Deutschland Pflicht. 
            Stellen Sie sicher, dass Ihre Firmendaten vollständig und korrekt sind.
          </p>
        </div>
      </div>
      <SaveBar {...form} discard={form.discard} onSave={handleSave} />
    </div>
  );
}

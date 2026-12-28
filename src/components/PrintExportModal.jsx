import { useEffect, useMemo, useState } from 'react';
import styled from '@emotion/styled';
import { keyframes } from '@emotion/react';
import { BED_PRESETS } from '../print/exportPrint';

const fadeIn = keyframes`
  from { opacity: 0; }
  to { opacity: 1; }
`;

const Overlay = styled.div`
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.78);
  backdrop-filter: blur(12px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1200;
  animation: ${fadeIn} 0.25s ease;
  padding: 16px;
`;

const Card = styled.div`
  width: min(640px, 100%);
  max-height: min(92vh, 900px);
  overflow: auto;
  background: rgba(18, 19, 24, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 24px;
  padding: 32px 28px 28px;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.4);
  color: white;
`;

const Title = styled.h2`
  font-family: 'SartoshiScript';
  font-size: 2.2em;
  margin: 0 0 8px 0;
  line-height: 1.15;
  text-align: center;
  background: linear-gradient(135deg, ${(p) => p.themeColor} 0%, ${(p) => p.themeColor}DD 100%);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
`;

const Lead = styled.p`
  margin: 0 0 20px 0;
  text-align: center;
  color: rgba(255, 255, 255, 0.7);
  font-size: 1.05em;
`;

const Section = styled.div`
  margin-bottom: 18px;
`;

const Label = styled.div`
  font-family: 'SartoshiScript';
  font-size: 1.25em;
  margin-bottom: 8px;
  color: rgba(255, 255, 255, 0.9);
`;

const ChoiceRow = styled.div`
  display: grid;
  grid-template-columns: repeat(${(p) => p.cols || 3}, minmax(0, 1fr));
  gap: 8px;

  @media (max-width: 640px) {
    grid-template-columns: 1fr;
  }
`;

const Choice = styled.button`
  text-align: left;
  padding: 12px 12px;
  border-radius: 14px;
  cursor: pointer;
  color: white;
  background: ${(p) => (p.active ? `linear-gradient(135deg, ${p.themeColor}CC 0%, ${p.themeColor}99 100%)` : 'rgba(255,255,255,0.05)')};
  border: 1px solid ${(p) => (p.active ? p.themeColor : 'rgba(255,255,255,0.1)')};
  transition: all 0.2s ease;

  strong {
    display: block;
    font-family: 'SartoshiScript';
    font-size: 1.15em;
    font-weight: 400;
  }

  span {
    display: block;
    margin-top: 4px;
    font-size: 0.82em;
    opacity: 0.75;
    line-height: 1.3;
  }
`;

const SlotList = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`;

const SlotRow = styled.div`
  display: flex;
  gap: 10px;
  align-items: flex-start;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  padding: 10px 12px;
`;

const Swatch = styled.div`
  width: 28px;
  height: 28px;
  border-radius: 8px;
  flex: none;
  background: ${(p) => p.color};
  border: 1px solid rgba(255, 255, 255, 0.25);
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.2);
`;

const SlotMeta = styled.div`
  min-width: 0;
  strong {
    display: block;
    font-weight: 600;
  }
  span {
    display: block;
    color: rgba(255, 255, 255, 0.65);
    font-size: 0.85em;
    word-break: break-word;
  }
`;

const Footer = styled.div`
  display: flex;
  gap: 10px;
  margin-top: 8px;
`;

const FooterBtn = styled.button`
  flex: 1;
  padding: 14px;
  border-radius: 16px;
  font-family: 'SartoshiScript';
  font-size: 1.3em;
  cursor: pointer;
  color: white;
  background: ${(p) => (p.primary
    ? `linear-gradient(135deg, ${p.themeColor}CC 0%, ${p.themeColor}99 100%)`
    : 'rgba(255,255,255,0.07)')};
  border: 1px solid ${(p) => (p.primary ? `${p.themeColor}66` : 'rgba(255,255,255,0.1)')};

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
`;

const Status = styled.div`
  min-height: 1.3em;
  margin: 8px 0 4px;
  color: ${(p) => p.themeColor};
  text-align: center;
`;

const BRANDS = [
  { id: 'bambu', title: 'Bambu Lab', detail: 'Bambu Studio / OrcaSlicer .3mf' },
  { id: 'prusa', title: 'Prusa', detail: 'PrusaSlicer .3mf' },
  { id: 'generic', title: 'Generic / Cura', detail: 'Universal .3mf or STL zip' },
];

const BEDS = [
  { id: 'standard', title: 'Standard', detail: 'Full-size beds' },
  { id: 'mini', title: 'Mini', detail: 'A1 mini / Prusa MINI' },
  { id: 'micro', title: 'Micro', detail: '120 mm beds' },
];

const COLORS = [
  { id: 1, title: '1 color', detail: 'Single extruder' },
  { id: 4, title: '4 colors', detail: '1 AMS / MMU' },
  { id: 8, title: 'Up to 8 colors', detail: 'Dual AMS' },
];

const COLOR_MODES = [
  { id: 'full', title: 'Full multicolor', detail: 'Slow · swaps on many layers' },
  { id: 'part', title: 'One color per part', detail: 'Fast · recommended' },
  { id: 'single', title: 'Single color', detail: 'Paint later' },
];

export default function PrintExportModal({
  themeColor,
  onClose,
  onExport,
  loadPreview,
  exporting,
  status,
}) {
  const [brand, setBrand] = useState('bambu');
  const [bed, setBed] = useState('standard');
  const [colorCount, setColorCount] = useState(4);
  const [colorMode, setColorMode] = useState('part');
  const [format, setFormat] = useState('3mf');
  const [palette, setPalette] = useState(null);
  const [previewError, setPreviewError] = useState('');

  useEffect(() => {
    if (brand === 'generic' || bed === 'micro') {
      setColorCount(1);
    }
  }, [brand, bed]);

  useEffect(() => {
    if (brand !== 'generic') setFormat('3mf');
  }, [brand]);

  useEffect(() => {
    let cancelled = false;
    setPreviewError('');
    loadPreview(colorCount)
      .then((result) => {
        if (!cancelled) setPalette(result);
      })
      .catch((err) => {
        if (!cancelled) setPreviewError(err.message || 'Could not read avatar colors');
      });
    return () => {
      cancelled = true;
    };
  }, [colorCount, loadPreview]);

  const bedLabel = useMemo(() => BED_PRESETS[brand][bed].label, [brand, bed]);

  return (
    <Overlay onClick={onClose}>
      <Card onClick={(e) => e.stopPropagation()} data-testid="print-export-modal">
        <Title themeColor={themeColor}>3D Print</Title>
        <Lead>
          Client-side figurine export with a D-keyed neck joint, flat body, and drop-in display base.
        </Lead>

        <Section>
          <Label>Printer / Slicer Brand</Label>
          <ChoiceRow cols={3}>
            {BRANDS.map((item) => (
              <Choice
                key={item.id}
                type="button"
                active={brand === item.id}
                themeColor={themeColor}
                data-testid={`print-brand-${item.id}`}
                onClick={() => setBrand(item.id)}
              >
                <strong>{item.title}</strong>
                <span>{item.detail}</span>
              </Choice>
            ))}
          </ChoiceRow>
        </Section>

        {brand === 'generic' && (
          <Section>
            <Label>Generic format</Label>
            <ChoiceRow cols={2}>
              <Choice type="button" active={format === '3mf'} themeColor={themeColor} data-testid="print-format-3mf" onClick={() => setFormat('3mf')}>
                <strong>Universal .3mf</strong>
                <span>Colored parts for Cura and other slicers</span>
              </Choice>
              <Choice type="button" active={format === 'stl'} themeColor={themeColor} data-testid="print-format-stl" onClick={() => setFormat('stl')}>
                <strong>STL zip</strong>
                <span>Separate head, body, and base STLs</span>
              </Choice>
            </ChoiceRow>
          </Section>
        )}

        <Section>
          <Label>Bed Size · {bedLabel}</Label>
          <ChoiceRow cols={3}>
            {BEDS.map((item) => (
              <Choice
                key={item.id}
                type="button"
                active={bed === item.id}
                themeColor={themeColor}
                data-testid={`print-bed-${item.id}`}
                onClick={() => setBed(item.id)}
              >
                <strong>{item.title}</strong>
                <span>{item.detail}</span>
              </Choice>
            ))}
          </ChoiceRow>
        </Section>

        <Section>
          <Label>Number of Colors</Label>
          <ChoiceRow cols={3}>
            {COLORS.map((item) => (
              <Choice
                key={item.id}
                type="button"
                active={colorCount === item.id}
                themeColor={themeColor}
                onClick={() => setColorCount(item.id)}
              >
                <strong>{item.title}</strong>
                <span>{item.detail}</span>
              </Choice>
            ))}
          </ChoiceRow>
        </Section>

        <Section>
          <Label>Color mode</Label>
          <ChoiceRow cols={3}>
            {COLOR_MODES.map((item) => (
              <Choice
                key={item.id}
                type="button"
                active={colorMode === item.id}
                themeColor={themeColor}
                data-testid={`print-color-mode-${item.id}`}
                onClick={() => setColorMode(item.id)}
              >
                <strong>{item.title}</strong>
                <span>{item.detail}</span>
              </Choice>
            ))}
          </ChoiceRow>
          <Lead>
            {colorMode === 'full' && 'Each trait keeps its own filament, so the printer swaps colors on many layers.'}
            {colorMode === 'part' && 'Body, head, hat, and base each use one filament. Tiny details join the nearest part.'}
            {colorMode === 'single' && 'One filament for the whole figurine. Paint it after printing.'}
          </Lead>
        </Section>

        <Section>
          <Label>Filament slot preview</Label>
          {previewError && <Lead>{previewError}</Lead>}
          {!palette && !previewError && <Lead>Reading trait colors…</Lead>}
          {palette && (
            <SlotList data-testid="print-color-preview">
              {palette.slots.map((slot) => (
                <SlotRow key={slot.slot}>
                  <Swatch color={slot.hex} />
                  <SlotMeta>
                    <strong>
                      Slot {slot.slot}: {slot.name} ({slot.hex})
                    </strong>
                    <span>{slot.traits.length ? slot.traits.join(', ') : 'Unused'}</span>
                  </SlotMeta>
                </SlotRow>
              ))}
            </SlotList>
          )}
        </Section>

        <Status themeColor={themeColor}>{status}</Status>

        <Footer>
          <FooterBtn type="button" themeColor={themeColor} onClick={onClose} disabled={exporting}>
            Cancel
          </FooterBtn>
          <FooterBtn
            type="button"
            primary
            themeColor={themeColor}
            disabled={exporting}
            data-testid="print-export-download"
            onClick={() => onExport({
              brand,
              bed,
              colorCount: colorMode === 'single' ? 1 : colorCount,
              colorMode,
              format: brand === 'generic' ? format : '3mf',
            })}
          >
            {exporting ? 'Preparing…' : 'Download'}
          </FooterBtn>
        </Footer>
      </Card>
    </Overlay>
  );
}

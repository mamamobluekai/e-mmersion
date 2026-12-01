import { useId, useRef } from 'react';
import { matchMarinduqueAddress } from '../../utils/marinduqueAddress';
import styles from './CompanyAddressField.module.css';

export default function CompanyAddressField({
  value,
  onChange,
  focusAddress,
  required = true,
  className,
  suggestionClassName,
  label = 'Company Address',
  controlClassName,
  placeholder = 'Street, Barangay, City',
  rows = 2,
  multiline = true,
  readOnly = false,
}) {
  const controlRef = useRef(null);
  const id = useId();
  const { hasProvince, suggestions } = matchMarinduqueAddress(value);
  const matches = suggestions.filter(({ address }) => address.length <= 2000);
  const complete = matches.some(({ address }) => address === value.trim());
  const controlProps = {
    ref: controlRef,
    id,
    className: controlClassName,
    value,
    placeholder,
    onChange: (event) => onChange(event.target.value),
    maxLength: 2000,
    required,
    readOnly,
    'aria-describedby': id + '-help',
    'data-initial-focus': focusAddress ? '' : undefined,
  };

  return (
    <div className={className}>
      <label htmlFor={id}>{label}{required ? ' *' : ''}</label>
      {multiline
        ? <textarea {...controlProps} rows={rows} />
        : <input {...controlProps} type="text" />}
      <small id={id + '-help'} className={styles.addressHelp} aria-live="polite">
        {complete ? 'Marinduque locality matched.' : matches.length
          ? 'Choose a suggested Marinduque locality to complete the address.'
          : hasProvince ? 'Marinduque entered. Add the barangay and municipality for a more specific match.'
          : 'Type a Marinduque barangay or municipality, or include one after a street or sitio.'}
      </small>
      {!complete && matches.length > 0 && (
        <div className={styles.addressSuggestions} role="group" aria-label="Suggested Marinduque localities">
          {matches.map(({ name, address }) => (
            <button
              key={name}
              type="button"
              className={suggestionClassName}
              disabled={readOnly}
              onClick={() => {
                controlRef.current.focus();
                onChange(address);
              }}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}


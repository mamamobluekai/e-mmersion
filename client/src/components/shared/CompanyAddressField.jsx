import { useId, useRef } from 'react';
import { matchMarinduqueAddress } from '../../utils/marinduqueAddress';
import styles from './CompanyAddressField.module.css';

export default function CompanyAddressField({ value, onChange, focusAddress, required = true, className, suggestionClassName }) {
  const textareaRef = useRef(null);
  const id = useId();
  const { hasProvince, suggestions } = matchMarinduqueAddress(value);
  const matches = suggestions.filter(({ address }) => address.length <= 2000);
  const complete = matches.some(({ address }) => address === value.trim());

  return (
    <div className={className}>
      <label htmlFor={id}>Company Address{required ? ' *' : ''}</label>
      <textarea
        ref={textareaRef}
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={2000}
        rows={2}
        required={required}
        aria-describedby={id + '-help'}
        data-initial-focus={focusAddress ? '' : undefined}
      />
      <small id={id + '-help'} className={styles.addressHelp} aria-live="polite">
        {complete ? 'Marinduque locality matched.' : matches.length
          ? 'Use a suggested Marinduque locality to complete the address.'
          : hasProvince ? 'Marinduque entered. Add the barangay and municipality for a more specific match.'
          : 'Include the barangay and municipality, such as Tabi, Boac. Add any sitio, purok, or street before them.'}
      </small>
      {!complete && matches.length > 0 && (
        <div className={styles.addressSuggestions} role="group" aria-label="Suggested Marinduque localities">
          {matches.map(({ name, address }) => (
            <button
              key={name}
              type="button"
              className={suggestionClassName}
              onClick={() => {
                textareaRef.current.focus();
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


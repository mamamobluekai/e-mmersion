export const profileFields = { name: 'Name', email: 'Email address', phone: 'Phone number' };

export function displayProfileValue(field, value) {
  return field === 'name' ? [value?.first_name, value?.last_name].filter(Boolean).join(' ') || 'Not set' : value || 'Not set';
}

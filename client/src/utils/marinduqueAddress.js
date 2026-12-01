// Philippine Statistics Authority PSGC, Marinduque municipalities and barangays.
// https://psa.gov.ph/classification/psgc/citimuni/1704000000 (CC BY 4.0)
const barangaysByMunicipality = {
  "Boac": [
    "Agot", "Agumaymayan", "Amoingon", "Apitong", "Balagasan",
    "Balaring", "Balimbing", "Balogo", "Bangbangalon", "Bamban",
    "Bantad", "Bantay", "Bayuti", "Binunga", "Boi",
    "Boton", "Buliasnin", "Bunganay", "Maligaya", "Caganhao",
    "Canat", "Catubugan", "Cawit", "Daig", "Daypay",
    "Duyay", "Ihatub", "Isok II Pob.", "Hinapulan", "Laylay",
    "Lupac", "Mahinhin", "Mainit", "Malbog", "Malusak",
    "Mansiwat", "Mataas Na Bayan", "Maybo", "Mercado", "Murallon",
    "Ogbac", "Pawa", "Pili", "Poctoy", "Poras",
    "Puting Buhangin", "Puyog", "Sabong", "San Miguel", "Santol",
    "Sawi", "Tabi", "Tabigue", "Tagwak", "Tambunan",
    "Tampus", "Tanza", "Tugos", "Tumagabok", "Tumapon",
    "Isok I",
  ],
  "Buenavista": [
    "Bagacay", "Bagtingon", "Bicas-bicas", "Caigangan", "Daykitin",
    "Libas", "Malbog", "Sihi", "Timbo", "Tungib-Lipata",
    "Yook", "Barangay I", "Barangay II", "Barangay III", "Barangay IV",
  ],
  "Gasan": [
    "Antipolo", "Bachao Ibaba", "Bachao Ilaya", "Bacongbacong", "Bahi",
    "Bangbang", "Banot", "Banuyo", "Bognuyan", "Cabugao",
    "Dawis", "Dili", "Libtangin", "Mahunig", "Mangiliol",
    "Masiga", "Matandang Gasan", "Pangi", "Pinggan", "Tabionan",
    "Tapuyan", "Tiguion", "Barangay I", "Barangay II", "Barangay III",
  ],
  "Mogpog": [
    "Anapog-Sibucao", "Argao", "Balanacan", "Banto", "Bintakay",
    "Bocboc", "Butansapa", "Candahon", "Capayang", "Danao",
    "Dulong Bayan", "Gitnang Bayan", "Guisian", "Hinadharan", "Hinanggayon",
    "Ino", "Janagdong", "Lamesa", "Laon", "Magapua",
    "Malayak", "Malusak", "Mampaitan", "Mangyan-Mababad", "Market Site",
    "Mataas Na Bayan", "Mendez", "Nangka I", "Nangka II", "Paye",
    "Pili", "Puting Buhangin", "Sayao", "Silangan", "Sumangga",
    "Tarug", "Villa Mendez",
  ],
  "Santa Cruz": [
    "Alobo", "Angas", "Aturan", "Bagong Silang Pob.", "Baguidbirin",
    "Baliis", "Balogo", "Banahaw Pob.", "Bangcuangan", "Banogbog",
    "Biga", "Botilao", "Buyabod", "Dating Bayan", "Devilla",
    "Dolores", "Haguimit", "Hupi", "Ipil", "Jolo",
    "Kaganhao", "Kalangkang", "Kamandugan", "Kasily", "Kilo-kilo",
    "Kinyaman", "Labo", "Lamesa", "Landy", "Lapu-lapu Pob.",
    "Libjo", "Lipa", "Lusok", "Maharlika Pob.", "Makulapnit",
    "Maniwaya", "Manlibunan", "Masaguisi", "Masalukot", "Matalaba",
    "Mongpong", "Morales", "Napo", "Pag-Asa Pob.", "Pantayin",
    "Polo", "Pulong-Parang", "Punong", "San Antonio", "San Isidro",
    "Tagum", "Tamayo", "Tambangan", "Tawiran", "Taytay",
  ],
  "Torrijos": [
    "Bangwayin", "Bayakbakin", "Bolo", "Bonliw", "Buangan",
    "Cabuyo", "Cagpo", "Dampulan", "Kay Duke", "Mabuhay",
    "Makawayan", "Malibago", "Malinao", "Maranlig", "Marlangga",
    "Matuyatuya", "Nangka", "Pakaskasan", "Payanas", "Poblacion",
    "Poctoy", "Sibuyao", "Suha", "Talawan", "Tigwi",
  ],
};

function normalize(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function words(value) {
  return Array.from(value.matchAll(/[\p{L}\p{N}]+/gu), (word) => ({
    text: normalize(word[0]),
    start: word.index,
  }));
}

const localities = Object.entries(barangaysByMunicipality).flatMap(([municipality, barangays]) => {
  const municipalNames = municipality === 'Santa Cruz' ? ['Santa Cruz', 'Sta Cruz'] : [municipality];
  return ['', ...barangays].map((barangay) => {
    const name = [barangay, municipality, 'Marinduque'].filter(Boolean).join(', ');
    const barangayName = barangay.replace(/ Pob\.$/, '');
    const barangayVariants = new Set([barangay, barangayName]);
    if (municipality === 'Santa Cruz' && barangay === 'Kinyaman') {
      barangayVariants.add('Kiñaman');
    }
    if (barangay && !barangay.startsWith('Barangay ')) {
      for (const variant of [...barangayVariants]) {
        barangayVariants.add(`Barangay ${variant}`);
        barangayVariants.add(`Brgy ${variant}`);
      }
    } else if (barangay) {
      barangayVariants.add(barangay.replace('Barangay ', 'Brgy '));
    }
    const aliases = [...barangayVariants].flatMap((variant) => [
      ...(variant ? [variant] : []),
      ...municipalNames.map((town) => [variant, town].filter(Boolean).join(' ')),
    ]).map((alias) => words(alias).map(({ text }) => text));
    return { name, aliases };
  });
});

export function matchMarinduqueAddress(address) {
  const tokens = words(address);
  const hasProvince = tokens.at(-1)?.text === 'marinduque';
  if (hasProvince) tokens.pop();

  let longest = 0;
  let suggestions = [];
  for (const { name, aliases } of localities) {
    const length = aliases.reduce((best, alias) => {
      if (alias.length <= best || alias.length > tokens.length) return best;
      const offset = tokens.length - alias.length;
      return alias.every((part, index) => part === tokens[offset + index].text) ? alias.length : best;
    }, 0);
    if (!length || length < longest) continue;
    const start = tokens[tokens.length - length].start;
    const detail = address.slice(0, start).replace(/[\s,;]+$/, '');
    // A bare sitio or purok name can also be a barangay name. Preserve it.
    if (/\b(?:sitio|purok)\s*$/i.test(detail)) continue;
    if (length > longest) {
      longest = length;
      suggestions = [];
    }
    suggestions.push({ name, address: [detail, name].filter(Boolean).join(', ') });
  }

  if (suggestions.length || !tokens.length || tokens.at(-1).text.length < 2) {
    return { hasProvince, suggestions };
  }

  let longestPrefix = 0;
  for (const { name, aliases } of localities) {
    let length = 0;
    for (const alias of aliases) {
      const maxLength = Math.min(alias.length, tokens.length);
      for (let candidateLength = 1; candidateLength <= maxLength; candidateLength += 1) {
        const tokenOffset = tokens.length - candidateLength;
        const matches = Array.from({ length: candidateLength }, (_, index) => {
          const typed = tokens[tokenOffset + index].text;
          const localityToken = alias[index];
          return index === candidateLength - 1
            ? localityToken.startsWith(typed)
            : localityToken === typed;
        }).every(Boolean);
        if (matches) length = Math.max(length, candidateLength);
      }
    }

    if (!length || length < longestPrefix) continue;
    const start = tokens[tokens.length - length].start;
    const detail = address.slice(0, start).replace(/[\s,;]+$/, '');
    if (/\b(?:sitio|purok)\s*$/i.test(detail)) continue;
    if (length > longestPrefix) {
      longestPrefix = length;
      suggestions = [];
    }
    suggestions.push({ name, address: [detail, name].filter(Boolean).join(', ') });
  }

  return { hasProvince, suggestions };
}

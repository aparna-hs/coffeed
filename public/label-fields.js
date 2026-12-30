export const labelFields = {
  coffee: {
    name: ['Coffee name', 100],
    roaster: ['Roaster', 80],
    coffee_type: ['Coffee type', 60],
    origin: ['Origin', 160],
    producer: ['Producer / farm', 160],
    process: ['Process', 100],
    variety: ['Variety', 160],
    roast_level: ['Roast level', 60],
    tasting_notes: ['Tasting notes', 80]
  },
  bag: {
    roast_date: ['Roast date', 10],
    net_weight: ['Net weight', 40]
  }
};

export const maxNotes = 12;

const properNames = new Set(['name','roaster','origin','producer','variety']);
const codes = new Set(['USA','UK','UAE','DRC','AA','AB','SHB','SHG','G1','G2','CO2','EA','SWP','CVA','SCA','F1','SL28','SL34']);

export function labelCase(field,value) {
  if (Array.isArray(value)) return value.map(note=>labelCase(field,note));
  if (!value || value !== value.toUpperCase() || field === 'roast_date') return value;
  if (field === 'net_weight') return value.replace(/(KG|G|OZ|LBS?)\b/g,unit=>unit.toLowerCase());
  const formatted = value.replace(/[\p{L}\p{N}]+(?:['’]\p{L}+)*/gu,(word,index)=>{
    if (codes.has(word) || /\d/.test(word)) return word;
    return index === 0 || properNames.has(field) ? word[0]+word.slice(1).toLowerCase() : word.toLowerCase();
  });
  return formatted.length <= value.length ? formatted : value;
}

export function blankLabel() {
  const result = {coffee:{},bag:{}};
  for (const group of Object.keys(labelFields)) {
    for (const key of Object.keys(labelFields[group])) result[group][key] = key === 'tasting_notes' ? [] : null;
  }
  return result;
}

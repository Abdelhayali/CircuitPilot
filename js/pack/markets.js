'use strict';
// Packaging / documentation items per target market. This is a CHECKLIST to discuss with a compliance professional,
// not legal advice: rules change and depend on the exact product. Every item is shown as
// "Requirement — verify with a professional / regulator". `when` limits an item to some products
// (electronic, battery, wireless, mains, children, retail); `mark` = the icon id that should appear on the pack.
const PackMarkets = (() => {
  const M = {
    EU: { name: 'European Union', lang: 'Official language(s) of each member state where it is sold', items: [
      { item: 'CE marking', detail: 'On the product (or packaging/docs if the product is too small) when an EU directive applies (LVD, EMC, RED, Toy Safety…). Needs an EU Declaration of Conformity.', when: 'electronic', mark: 'ce' },
      { item: 'WEEE crossed-out wheelie bin', detail: 'Electrical and electronic equipment: symbol on the product (packaging/manual if too small); register with each country’s WEEE scheme.', when: 'electronic', mark: 'weee' },
      { item: 'Battery marking (EU Battery Regulation 2023/1542)', detail: 'Crossed-out bin on batteries/packaging, chemistry and capacity labels; collection information in the manual.', when: 'battery', mark: 'battery' },
      { item: 'GPSR product identification', detail: 'General Product Safety Regulation: type/batch/serial number, manufacturer name, postal and electronic address on the product, packaging or accompanying document.' },
      { item: 'EU responsible person', detail: 'Non-EU manufacturers: name and address of the EU-based economic operator (importer/authorised representative).' },
      { item: 'Language of safety information', detail: 'Instructions and safety information in the language(s) of the member state where sold.' },
      { item: 'Radio equipment information (RED)', detail: 'Frequency bands and maximum transmitted power in the manual; simplified DoC text.', when: 'wireless' },
      { item: 'Packaging recycling labels', detail: 'France: Triman + Info-tri; Italy: material identification codes (e.g. PAP 21) and disposal instructions; check the EU PPWR timeline.', mark: 'recycle' },
      { item: 'Toy safety warnings', detail: '“Not suitable for children under 36 months” + reason, CE marking, age grading.', when: 'children', mark: 'age3' },
    ] },
    UK: { name: 'United Kingdom', lang: 'English', items: [
      { item: 'UKCA marking (or CE where still accepted)', detail: 'Check the current UK government acceptance of CE marking for your product type.', when: 'electronic', mark: 'ukca' },
      { item: 'UK importer / manufacturer name and address', detail: 'On the product, packaging or accompanying document.' },
      { item: 'WEEE crossed-out wheelie bin', detail: 'Electrical products; producer registration.', when: 'electronic', mark: 'weee' },
      { item: 'PSTI (connected products)', detail: 'Product Security and Telecommunications Infrastructure Act: statement of compliance and the defined security-update support period.', when: 'wireless' },
      { item: 'Battery marking and take-back information', detail: 'Crossed-out bin and chemistry symbol.', when: 'battery', mark: 'battery' },
      { item: 'English instructions and safety information', detail: '' },
    ] },
    US: { name: 'United States', lang: 'English (Spanish often added)', items: [
      { item: 'FCC Part 15 statement / FCC ID', detail: 'Unintentional radiators: SDoC + compliance statement in the manual; radios: FCC ID on the product label.', when: 'electronic', mark: 'fcc' },
      { item: 'Country of origin (“Made in …”)', detail: 'CBP marking rules for imported goods; legible and permanent.' },
      { item: 'UPC barcode for retail', detail: 'GS1 US company prefix needed for retail sale.', when: 'retail', mark: 'barcode' },
      { item: 'California Proposition 65 warning', detail: 'If the product exposes users to listed chemicals (e.g. lead in solder, PVC cables).', when: 'electronic' },
      { item: 'Written warranty (Magnuson-Moss)', detail: 'If you offer a written warranty, FTC rules on its content and pre-sale availability apply.' },
      { item: 'Lithium battery shipping', detail: 'UN 38.3 test summary; lithium battery handling mark on shipping cartons.', when: 'battery', mark: 'battery' },
      { item: 'CPSIA (children’s products)', detail: 'Tracking label, Children’s Product Certificate, small-parts warning.', when: 'children', mark: 'age3' },
      { item: 'NRTL listing (UL/ETL) for mains-powered products', detail: 'Often required by retailers.', when: 'mains' },
    ] },
    CA: { name: 'Canada', lang: 'English AND French', items: [
      { item: 'Bilingual labelling', detail: 'Consumer Packaging and Labelling Act: mandatory information in English and French.' },
      { item: 'ISED ICES-003 / RSS statements, IC ID', detail: 'Compliance statements in English and French in the manual; IC number on radios.', when: 'electronic' },
      { item: 'Dealer name and principal place of business', detail: 'On the package.' },
      { item: 'Battery / e-waste stewardship', detail: 'Provincial take-back programs.', when: 'battery' },
      { item: 'Canada Consumer Product Safety Act', detail: 'Children’s products: small-parts and age warnings.', when: 'children', mark: 'age3' },
    ] },
    CN: { name: 'China', lang: 'Simplified Chinese', items: [
      { item: 'CCC mark', detail: 'Products in the CCC catalogue (many mains-powered and IT products).', when: 'mains' },
      { item: 'Chinese-language labelling (GB 5296)', detail: 'Product name, manufacturer, origin, standards, warnings in Chinese.' },
      { item: 'China RoHS (SJ/T 11364)', detail: 'Environment-friendly use period (EFUP) logo and hazardous-substance table.', when: 'electronic' },
      { item: 'SRRC type approval', detail: 'Radio equipment.', when: 'wireless' },
      { item: 'Excessive packaging limits (GB 23350)', detail: 'Applies to some consumer product categories.' },
    ] },
    JP: { name: 'Japan', lang: 'Japanese', items: [
      { item: 'PSE mark', detail: 'Electrical Appliances and Materials Safety Act (mains products, some lithium-ion batteries).', when: 'mains' },
      { item: 'Giteki (TELEC) mark', detail: 'Radio equipment certification.', when: 'wireless' },
      { item: 'Recycling identification marks', detail: 'Containers and Packaging Recycling Act: プラ / 紙 marks on packaging.', mark: 'recycle' },
      { item: 'Japanese instructions and warnings', detail: '' },
    ] },
    AU: { name: 'Australia / New Zealand', lang: 'English', items: [
      { item: 'RCM mark', detail: 'Electrical and radio equipment; supplier registered on the national database.', when: 'electronic' },
      { item: 'Button / coin battery mandatory standards', detail: 'Child-resistant packaging, warning text and symbols — strictly enforced.', when: 'battery', mark: 'battery' },
      { item: 'Country of origin labelling', detail: 'Required for some product categories; recommended generally.' },
      { item: 'Australasian Recycling Label (ARL)', detail: 'Voluntary but expected by many retailers.', mark: 'recycle' },
    ] },
    GCC: { name: 'Saudi Arabia / Gulf (GCC)', lang: 'Arabic (Arabic + English common)', items: [
      { item: 'SASO / SABER product certificate', detail: 'Saudi Arabia: product and shipment certificates through SABER.' },
      { item: 'G-mark (GCC conformity tracking symbol)', detail: 'Low-voltage electrical products and toys.', when: 'electronic' },
      { item: 'Arabic labelling', detail: 'Product name, origin, manufacturer, warnings in Arabic.' },
      { item: 'CST / TRA type approval', detail: 'Radio and telecom equipment.', when: 'wireless' },
      { item: 'Country of origin', detail: 'On product and packaging.' },
    ] },
    IN: { name: 'India', lang: 'English or Hindi', items: [
      { item: 'BIS CRS registration mark (R-number)', detail: 'Electronics in the Compulsory Registration Scheme.', when: 'electronic' },
      { item: 'Legal Metrology (Packaged Commodities) declarations', detail: 'MRP incl. taxes, net quantity, manufacturer/packer/importer name and address, month and year of manufacture, consumer care details, country of origin.' },
      { item: 'E-waste Rules', detail: 'EPR authorisation; take-back information.', when: 'electronic', mark: 'weee' },
      { item: 'WPC ETA approval', detail: 'Radio equipment.', when: 'wireless' },
    ] },
    EG: { name: 'Egypt', lang: 'Arabic', items: [
      { item: 'Arabic labelling', detail: 'Mandatory product information in Arabic.' },
      { item: 'EOS conformity', detail: 'Egyptian Organization for Standardization requirements for the product group.' },
      { item: 'NTRA approval', detail: 'Telecom and radio equipment.', when: 'wireless' },
      { item: 'Importer registration and country of origin', detail: 'GOEIC registration for some product groups; origin on packaging.' },
    ] },
  };
  // which `when` flags a product has
  function flags(prod) {
    const c = String(prod.category || '').toLowerCase(), txt = (c + ' ' + (prod.features || '') + ' ' + (prod.name || '')).toLowerCase();
    return {
      electronic: !!prod.electronic || /electr|pcb|sensor|device|gadget|charger|led|usb|bluetooth|wifi|battery|kit/.test(txt),
      battery: !!prod.battery || /batter|li-?ion|lipo|coin cell|cr20/.test(txt),
      wireless: !!prod.wireless || /bluetooth|ble|wi-?fi|wireless|radio|lora|zigbee|nfc|rf\b/.test(txt),
      mains: !!prod.mains || /mains|230 ?v|110 ?v|ac adapter|plug/.test(txt),
      children: !!prod.children || /toy|child|kid|baby/.test(txt),
      retail: prod.retail !== false,
    };
  }
  function items(code, prod) { const m = M[code]; if (!m) return []; const f = flags(prod); return m.items.filter(i => !i.when || f[i.when]); }
  return { M, flags, items, codes: Object.keys(M) };
})();

const { BLOOD_GROUPS, VEHICLE_TYPES, SOCIETY_ROLES, MAX_FAMILY, MAX_VEHICLES } = require('./constants');
const {
  normalizeFlatNo,
  oneLine,
  cleanText,
  normalizePhone,
  normalizeEmail,
  isValidMobile,
  isValidEmail,
  isValidDateOnly,
} = require('./normalize');

function first(value) {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function list(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function parseId(value) {
  const text = oneLine(first(value));
  return /^\d+$/.test(text) ? Number(text) : null;
}

/**
 * Turn a raw submitted body into a consistent "form" shape that can be used
 * both for validation and for re-rendering the form when something is wrong.
 */
function parseFormBody(body = {}, existing = null) {
  const existingFamily = new Map((existing?.family || []).map((row) => [row.id, row]));

  const familyLength = Math.max(
    list(body.familyName).length,
    list(body.familyRelation).length,
    list(body.familyDob).length,
    list(body.familyBloodGroup).length,
    list(body.familyOccupation).length,
    list(body.familyMobile).length,
    list(body.familyId).length,
    0,
  );

  const families = [];
  for (let i = 0; i < Math.min(familyLength, MAX_FAMILY + 3); i += 1) {
    const id = parseId(list(body.familyId)[i]);
    const oldRow = id ? existingFamily.get(id) : null;
    families.push({
      id: oldRow ? oldRow.id : null,
      name: first(list(body.familyName)[i]),
      relation: first(list(body.familyRelation)[i]),
      dob: first(list(body.familyDob)[i]),
      bloodGroup: first(list(body.familyBloodGroup)[i]),
      occupation: first(list(body.familyOccupation)[i]),
      mobile: first(list(body.familyMobile)[i]),
      existingPhoto: oldRow?.photo || null,
      removePhoto: first(list(body.familyRemovePhoto)[i]) === '1',
    });
  }

  const vehicleLength = Math.max(
    list(body.vehicleType).length,
    list(body.vehicleModel).length,
    list(body.vehicleNumber).length,
    list(body.vehicleId).length,
    0,
  );

  const existingVehicles = new Map((existing?.vehicles || []).map((row) => [row.id, row]));
  const vehicles = [];
  for (let i = 0; i < Math.min(vehicleLength, MAX_VEHICLES + 3); i += 1) {
    const id = parseId(list(body.vehicleId)[i]);
    vehicles.push({
      id: id && existingVehicles.has(id) ? id : null,
      type: oneLine(first(list(body.vehicleType)[i])).toUpperCase(),
      model: first(list(body.vehicleModel)[i]),
      number: first(list(body.vehicleNumber)[i]),
    });
  }

  const unitType = oneLine(first(body.unitType)).toLowerCase() === 'shop' ? 'shop' : 'flat';
  const selfOccupiedRaw = oneLine(first(body.selfOccupied));
  const wingRaw = unitType === 'shop' ? '' : oneLine(first(body.wing)).toUpperCase();
  const flatNumberRaw = oneLine(first(body.flatNumber)).toUpperCase();
  const combinedFlatNo = wingRaw && flatNumberRaw ? `${wingRaw}-${flatNumberRaw}` : (flatNumberRaw || first(body.flatNo));

  return {
    unitType,
    wing: wingRaw,
    flatNumber: flatNumberRaw,
    flatNo: combinedFlatNo,
    carpetArea: oneLine(first(body.carpetArea)),
    shareCertificateNo: oneLine(first(body.shareCertificateNo)),
    selfOccupied: selfOccupiedRaw === '1' || selfOccupiedRaw === '0' ? selfOccupiedRaw : '',
    salutation: oneLine(first(body.salutation)),
    name: first(body.name),
    jointOwnerSalutation: oneLine(first(body.jointOwnerSalutation)),
    jointOwnerName: first(body.jointOwnerName),
    address: first(body.address),
    careOf: first(body.careOf),
    mobile: first(body.mobile),
    whatsapp: first(body.whatsapp),
    email: first(body.email),
    occupation: first(body.occupation),
    societyRole: first(body.societyRole),
    dob: oneLine(first(body.dob)),
    bloodGroup: oneLine(first(body.bloodGroup)).toUpperCase(),
    existingPhoto: existing?.photo || null,
    removePhoto: first(body.removePhoto) === '1',
    family: families,
    vehicles,
  };
}

function formFromMember(member) {
  const flatMatch = String(member.flat_no || '').trim().toUpperCase().match(/^([AB])[\s\-/]*(.+)$/);
  return {
    unitType: member.unit_type === 'shop' ? 'shop' : 'flat',
    wing: member.unit_type === 'shop' ? '' : (flatMatch ? flatMatch[1] : ''),
    flatNumber: member.unit_type === 'shop' ? member.flat_no : (flatMatch ? flatMatch[2].trim() : member.flat_no),
    flatNo: member.flat_no,
    carpetArea: member.carpet_area || '',
    shareCertificateNo: member.share_certificate_no || '',
    selfOccupied: member.self_occupied ? '1' : '0',
    salutation: member.salutation || '',
    name: member.name,
    jointOwnerSalutation: member.joint_owner_salutation || '',
    jointOwnerName: member.joint_owner_name || '',
    address: member.address || '',
    careOf: member.care_of || '',
    mobile: member.mobile || '',
    whatsapp: member.whatsapp || '',
    email: member.email || '',
    occupation: member.occupation || '',
    societyRole: member.society_role || '',
    dob: member.dob || '',
    bloodGroup: member.blood_group || '',
    existingPhoto: member.photo || null,
    removePhoto: false,
    family: (member.family || []).map((row) => ({
      id: row.id,
      name: row.name,
      relation: row.relation,
      dob: row.dob || '',
      bloodGroup: row.blood_group || '',
      occupation: row.occupation || '',
      mobile: row.mobile || '',
      existingPhoto: row.photo || null,
      removePhoto: false,
    })),
    vehicles: (member.vehicles || []).map((row) => ({
      id: row.id,
      type: row.type,
      model: row.model || '',
      number: row.number,
    })),
  };
}

function emptyForm() {
  return {
    unitType: 'flat',
    wing: '',
    flatNumber: '',
    flatNo: '',
    carpetArea: '',
    shareCertificateNo: '',
    selfOccupied: '1',
    salutation: '',
    name: '',
    jointOwnerSalutation: '',
    jointOwnerName: '',
    address: '',
    careOf: '',
    mobile: '',
    whatsapp: '',
    email: '',
    occupation: '',
    societyRole: '',
    dob: '',
    bloodGroup: '',
    existingPhoto: null,
    removePhoto: false,
    family: [
      {
        id: null,
        name: '',
        relation: '',
        dob: '',
        bloodGroup: '',
        occupation: '',
    societyRole: '',
        mobile: '',
        existingPhoto: null,
        removePhoto: false,
      },
    ],
    vehicles: [{ id: null, type: '4W', model: '', number: '' }],
  };
}

function isBlankFamilyRow(row) {
  return ![row.name, row.relation, row.dob, row.bloodGroup, row.occupation, row.mobile].some(
    (value) => oneLine(value) !== '',
  );
}

function isBlankVehicleRow(row) {
  // The type select always has a value, so a row only counts as filled once
  // a model or registration number has been typed.
  return ![row.model, row.number].some((value) => oneLine(value) !== '');
}

/**
 * Validate a parsed form and return both an error map and cleaned data.
 * `uploads` comes from parseUploads(): { photo, familyPhotos: Map<rowIndex, file>, errors }.
 */
function validateMemberForm(form, uploads, existing = null) {
  const errors = {};
  const existingFamily = new Map((existing?.family || []).map((row) => [row.id, row]));

  const unitType = oneLine(form.unitType).toLowerCase() === 'shop' ? 'shop' : 'flat';
  const unitNumberLabel = unitType === 'shop' ? 'Shop number' : 'Flat number';
  const flatNo = normalizeFlatNo(form.flatNo);
  if (!flatNo) {
    errors.flatNo = `${unitNumberLabel} is required.`;
  } else if (flatNo.length > 20) {
    errors.flatNo = `${unitNumberLabel} must be 20 characters or fewer.`;
  } else if (!/^[A-Z0-9][A-Z0-9\-/ ]*$/.test(flatNo)) {
    errors.flatNo = unitType === 'shop'
      ? 'Use letters, numbers, hyphens or slashes only (for example, Shop-1).'
      : 'Use letters, numbers, hyphens or slashes only (for example, A-101).';
  }

  if (form.selfOccupied !== '1' && form.selfOccupied !== '0') {
    errors.selfOccupied = 'Please choose whether the flat is self-occupied.';
  }

  const name = oneLine(form.name);
  if (!name) errors.name = 'Full name is required.';
  else if (name.length > 100) errors.name = 'Name must be 100 characters or fewer.';

  const occupation = oneLine(form.occupation);
  if (occupation.length > 100) errors.occupation = 'Occupation must be 100 characters or fewer.';

  const careOf = oneLine(form.careOf);
  if (careOf.length > 150) errors.careOf = 'C/O address must be 150 characters or fewer.';

  const address = cleanText(form.address);
  if (address.length > 300) errors.address = 'Address must be 300 characters or fewer.';

  let mobile = '';
  if (!oneLine(form.mobile)) {
    errors.mobile = 'Mobile number is required.';
  } else {
    mobile = normalizePhone(form.mobile);
    if (!isValidMobile(mobile)) {
      errors.mobile = 'Enter a valid 10-digit Indian mobile number.';
    }
  }

  let whatsapp = '';
  if (oneLine(form.whatsapp)) {
    whatsapp = normalizePhone(form.whatsapp);
    if (!isValidMobile(whatsapp)) {
      errors.whatsapp = 'Enter a valid 10-digit WhatsApp number, or leave it blank.';
    }
  }

  const email = normalizeEmail(form.email);
  if (email && !isValidEmail(email)) {
    errors.email = 'Enter a valid email address, or leave it blank.';
  }

  const dob = oneLine(form.dob);
  if (dob && !isValidDateOnly(dob)) {
    errors.dob = 'Enter a valid date of birth (it cannot be in the future).';
  }

  const bloodGroup = oneLine(form.bloodGroup).toUpperCase();
  if (bloodGroup && !BLOOD_GROUPS.includes(bloodGroup)) {
    errors.bloodGroup = 'Choose a valid blood group.';
  }

  // Upload-level errors (wrong type, too large, too many files) are surfaced
  // at the top of the form so they cannot be missed.
  if (uploads.errors.length > 0) {
    errors._form = uploads.errors.join(' ');
  }

  const families = [];
  if (form.family.length > MAX_FAMILY) {
    // Extra blank rows are harmless, extra filled rows are not.
    const filledCount = form.family.filter((row, i) => !isBlankFamilyRow(row) || uploads.familyPhotos.has(i)).length;
    if (filledCount > MAX_FAMILY) {
      errors.family = `You can add up to ${MAX_FAMILY} family members.`;
    }
  }

  form.family.forEach((row, i) => {
    const prefix = `family.${i}`;
    const hasUpload = uploads.familyPhotos.has(i);
    if (isBlankFamilyRow(row) && !hasUpload) return;

    const rowName = oneLine(row.name);
    if (!rowName) errors[`${prefix}.name`] = 'Name is required.';
    else if (rowName.length > 100) errors[`${prefix}.name`] = 'Name must be 100 characters or fewer.';

    const relation = oneLine(row.relation);
    if (!relation) errors[`${prefix}.relation`] = 'Relation is required.';
    else if (relation.length > 40) errors[`${prefix}.relation`] = 'Relation must be 40 characters or fewer.';

    const rowDob = oneLine(row.dob);
    if (rowDob && !isValidDateOnly(rowDob)) {
      errors[`${prefix}.dob`] = 'Enter a valid date of birth.';
    }

    const rowBlood = oneLine(row.bloodGroup).toUpperCase();
    if (rowBlood && !BLOOD_GROUPS.includes(rowBlood)) {
      errors[`${prefix}.bloodGroup`] = 'Choose a valid blood group.';
    }

    const rowOccupation = oneLine(row.occupation);
    if (rowOccupation.length > 100) {
      errors[`${prefix}.occupation`] = 'Occupation must be 100 characters or fewer.';
    }

    let rowMobile = '';
    if (oneLine(row.mobile)) {
      rowMobile = normalizePhone(row.mobile);
      if (!isValidMobile(rowMobile)) {
        errors[`${prefix}.mobile`] = 'Enter a valid 10-digit mobile number, or leave it blank.';
      }
    }

    const oldRow = row.id ? existingFamily.get(row.id) : null;
    const keptPhoto = oldRow && !row.removePhoto ? oldRow.photo || null : null;

    families.push({
      name: rowName,
      relation,
      dob: rowDob || null,
      blood_group: rowBlood || null,
      occupation: rowOccupation || null,
      mobile: rowMobile || null,
      photo: keptPhoto,
      upload: hasUpload ? uploads.familyPhotos.get(i) : null,
    });
  });

  const orphanPhoto = [...uploads.familyPhotos.keys()].some(
    (rowIndex) => rowIndex < 0 || rowIndex >= form.family.length,
  );
  if (orphanPhoto) {
    const message = 'A family photo was attached to a row that no longer exists. Please re-select the photo.';
    errors._form = errors._form ? `${errors._form} ${message}` : message;
  }

  const vehicles = [];
  if (form.vehicles.length > MAX_VEHICLES) {
    const filledCount = form.vehicles.filter((row) => !isBlankVehicleRow(row)).length;
    if (filledCount > MAX_VEHICLES) {
      errors.vehicles = `You can add up to ${MAX_VEHICLES} vehicles.`;
    }
  }

  form.vehicles.forEach((row, i) => {
    const prefix = `vehicles.${i}`;
    if (isBlankVehicleRow(row)) return;

    const type = oneLine(row.type).toUpperCase();
    const model = oneLine(row.model);
    const number = oneLine(row.number).toUpperCase();

    if (!VEHICLE_TYPES.includes(type)) {
      errors[`${prefix}.type`] = 'Choose 2W or 4W.';
    }
    if (model.length > 80) {
      errors[`${prefix}.model`] = 'Model must be 80 characters or fewer.';
    }
    if (!number) {
      errors[`${prefix}.number`] = 'Vehicle number is required.';
    } else if (number.length > 20) {
      errors[`${prefix}.number`] = 'Vehicle number must be 20 characters or fewer.';
    }

    vehicles.push({
      type,
      model: model || null,
      number,
    });
  });

  const carpetArea = oneLine(form.carpetArea);
  if (carpetArea.length > 20) {
    errors.carpetArea = 'Carpet area must be 20 characters or fewer.';
  }
  const shareCertificateNo = oneLine(form.shareCertificateNo);
  if (shareCertificateNo.length > 40) {
    errors.shareCertificateNo = 'Share certificate no. must be 40 characters or fewer.';
  }

  const data = {
    unit_type: unitType,
    flat_no: flatNo,
    carpet_area: carpetArea || null,
    share_certificate_no: shareCertificateNo || null,
    self_occupied: form.selfOccupied === '1' ? 1 : 0,
    salutation: oneLine(form.salutation) || null,
    name,
    joint_owner_salutation: oneLine(form.jointOwnerName) ? (oneLine(form.jointOwnerSalutation) || null) : null,
    joint_owner_name: oneLine(form.jointOwnerName) || null,
    address: address || null,
    care_of: careOf || null,
    mobile,
    whatsapp: whatsapp || null,
    email: email || null,
    occupation: occupation || null,
    societyRole: SOCIETY_ROLES.includes(oneLine(form.societyRole)) ? oneLine(form.societyRole) : '',
    dob: dob || null,
    blood_group: bloodGroup || null,
    removePhoto: Boolean(form.removePhoto),
    family: families,
    vehicles,
  };

  return { errors, data };
}

module.exports = {
  parseFormBody,
  formFromMember,
  emptyForm,
  validateMemberForm,
};

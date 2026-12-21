// Validation functions for room and table data
import i18n from '../src/i18n';

export interface ValidationError {
  field: string;
  message: string;
}

// Room validation functions
export const validateRoomName = (name: string, existingNames: string[] = []): string | null => {
  if (!name || typeof name !== 'string') {
    return i18n.t('validation.roomNameRequired') as string;
  }

  if (name.trim().length === 0) {
    return i18n.t('validation.roomNameEmpty') as string;
  }

  if (name.length > 100) {
    return i18n.t('validation.nameTooLong', { max: 100 }) as string;
  }

  if (existingNames.some(n => n.toLowerCase() === name.trim().toLowerCase() && n !== name)) {
    return i18n.t('validation.roomNameDuplicate') as string;
  }

  // Check for special characters that might cause issues (bug 034: Unicode letters — à è é …)
  if (!/^[\p{L}\p{M}\p{N}\s\-_(),.'&]+$/u.test(name)) {
    return i18n.t('validation.roomInvalidChars') as string;
  }

  return null;
};

export const validateRoomDescription = (description: string): string | null => {
  if (description && description.length > 500) {
    return i18n.t('validation.descriptionTooLong', { max: 500 }) as string;
  }

  return null;
};

export const validateRoom = (room: any, allRooms: any[] = []): { isValid: boolean; errors: ValidationError[] } => {
  const errors: ValidationError[] = [];

  const nameError = validateRoomName(room.name, allRooms.filter(r => r.id !== room.id).map(r => r.name));
  if (nameError) {
    errors.push({ field: 'name', message: nameError });
  }

  const descriptionError = validateRoomDescription(room.description || '');
  if (descriptionError) {
    errors.push({ field: 'description', message: descriptionError });
  }

  return {
    isValid: errors.length === 0,
    errors
  };
};

// Table validation functions
export const validateTableName = (name: string, existingNames: string[] = []): string | null => {
  if (!name || typeof name !== 'string') {
    return i18n.t('validation.tableNameRequired') as string;
  }

  if (name.trim().length === 0) {
    return i18n.t('validation.tableNameEmpty') as string;
  }

  if (name.length > 50) {
    return i18n.t('validation.nameTooLong', { max: 50 }) as string;
  }

  if (existingNames.some(n => n.toLowerCase() === name.trim().toLowerCase() && n !== name)) {
    return i18n.t('validation.tableNameDuplicate') as string;
  }

  // Check for special characters that might cause issues (bug 034: Unicode letters — à è é …)
  if (!/^[\p{L}\p{M}\p{N}\s\-_(),.'&]+$/u.test(name)) {
    return i18n.t('validation.nameInvalidChars') as string;
  }

  return null;
};

export const validateTableRoomId = (roomId: string, allRoomIds: string[]): string | null => {
  if (!roomId || typeof roomId !== 'string') {
    return i18n.t('validation.roomRequired') as string;
  }

  if (!allRoomIds.includes(roomId)) {
    return i18n.t('validation.roomNotExist') as string;
  }

  return null;
};

export const validateTablePosition = (x: number, y: number): string | null => {
  if (typeof x !== 'number' || isNaN(x)) {
    return i18n.t('validation.positionInvalid') as string;
  }

  if (typeof y !== 'number' || isNaN(y)) {
    return i18n.t('validation.positionInvalid') as string;
  }

  if (x < 0 || x > 10000) {
    return i18n.t('validation.positionRange', { min: 0, max: 10000 }) as string;
  }

  if (y < 0 || y > 10000) {
    return i18n.t('validation.positionRange', { min: 0, max: 10000 }) as string;
  }

  return null;
};

export const validateTableSize = (width: number, height: number): string | null => {
  if (typeof width !== 'number' || isNaN(width)) {
    return i18n.t('validation.sizeInvalid') as string;
  }

  if (typeof height !== 'number' || isNaN(height)) {
    return i18n.t('validation.sizeInvalid') as string;
  }

  if (width < 20 || width > 500) {
    return i18n.t('validation.sizeRange', { min: 20, max: 500 }) as string;
  }

  if (height < 20 || height > 500) {
    return i18n.t('validation.sizeRange', { min: 20, max: 500 }) as string;
  }

  return null;
};

export const validateTableStatus = (status: string): string | null => {
  const validStatuses = ['available', 'occupied', 'reserved', 'unavailable', 'bill_requested'];
  if (!validStatuses.includes(status)) {
    return i18n.t('validation.statusInvalid') as string;
  }

  return null;
};

export const validateTable = (table: any, allRooms: any[], allTables: any[] = []): { isValid: boolean; errors: ValidationError[] } => {
  const errors: ValidationError[] = [];

  const nameError = validateTableName(table.name,
    allTables
      .filter(t => t.roomId === table.roomId && t.id !== table.id) // Only check tables in the same room
      .map(t => t.name)
  );
  if (nameError) {
    errors.push({ field: 'name', message: nameError });
  }

  const roomIdError = validateTableRoomId(table.roomId, allRooms.map(r => r.id));
  if (roomIdError) {
    errors.push({ field: 'roomId', message: roomIdError });
  }

  const positionError = validateTablePosition(parseFloat(table.x), parseFloat(table.y));
  if (positionError) {
    errors.push({ field: 'position', message: positionError });
  }

  const sizeError = validateTableSize(parseFloat(table.width), parseFloat(table.height));
  if (sizeError) {
    errors.push({ field: 'size', message: sizeError });
  }

  // Status is operational state set from the POS floor plan, never from a
  // creation form — only validate it when a value is actually provided.
  if (table.status !== undefined) {
    const statusError = validateTableStatus(table.status);
    if (statusError) {
      errors.push({ field: 'status', message: statusError });
    }
  }

  return {
    isValid: errors.length === 0,
    errors
  };
};

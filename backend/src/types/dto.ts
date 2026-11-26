/**
 * UserResponseDTO - A safe representation of a user for API responses
 * Excludes sensitive fields like password
 */
export interface UserResponseDTO {
  /** Public UUID identifier — the Int PK never leaves the backend. */
  id: string;
  name: string;
  username: string;
  role: string;
  email?: string | null;
  totpEnabled?: boolean;
  tokensRevokedAt: Date | null;
}

// Transform a user object to a DTO
export function toUserDTO(user: any): UserResponseDTO {
  return {
    id: user.publicId,
    name: user.name,
    username: user.username,
    role: user.role === 'ADMIN' ? 'Admin' : user.role,
    email: user.email ?? null,
    totpEnabled: Boolean(user.totpEnabled),
    tokensRevokedAt: user.tokensRevokedAt,
  };
}

// Transform an array of users to an array of DTOs
export function toUserDTOArray(users: any[]): UserResponseDTO[] {
  return users.map(toUserDTO);
}

// Safe representation for entities that reference users but don't expose full user data
export interface UserReferenceDTO {
  /** Public UUID identifier — the Int PK never leaves the backend. */
  id: string;
  name: string;
}

// Transform user data to a safe reference DTO (for cases where we need to reference a user without exposing full details)
export function toUserReferenceDTO(user: any): UserReferenceDTO {
  return {
    id: user.publicId,
    name: user.name,
  };
}

// Transform an array of users to an array of reference DTOs
export function toUserReferenceDTOArray(users: any[]): UserReferenceDTO[] {
  return users.map(toUserReferenceDTO);
}

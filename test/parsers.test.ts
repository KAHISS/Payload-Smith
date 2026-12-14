import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PayloadGenerator } from '../src/core/generator';
import { Language } from '../src/core/model';
import { parseSource } from '../src/core/parsers';
import { Registry } from '../src/core/registry';

function gen(lang: Language, src: string, root: string, opts = {}) {
  const res = parseSource(lang, src);
  const reg = new Registry();
  reg.add(res);
  const g = new PayloadGenerator(reg, { seed: 42, locale: 'pt_BR', ...opts });
  return { res, value: g.generate(root) as Record<string, any>, g };
}

const isUuid = (s: unknown) => typeof s === 'string' && /^[0-9a-f-]{36}$/.test(s);
const isEmail = (s: unknown) => typeof s === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);

test('Java: Spring DTO with validation, Jackson, Lombok and nested types', () => {
  const src = `
package com.acme.dto;

import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.time.*;
import java.util.*;

@Data
@Builder
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy.class)
public class CreateCustomerRequest extends BaseRequest {
    private static final long serialVersionUID = 1L;

    @NotBlank
    @Size(min = 3, max = 60)
    private String fullName;

    @Email @NotNull
    private String email; // primary e-mail

    @Pattern(regexp = "^\\\\d{5}-\\\\d{3}$")
    private String zipCode;

    @CPF
    private String cpf;

    @Min(18) @Max(99)
    private int age;

    @DecimalMin(value = "0.0", inclusive = false)
    @Digits(integer = 6, fraction = 2)
    private BigDecimal monthlyIncome;

    @Past
    @JsonFormat(pattern = "dd/MM/yyyy")
    private LocalDate birthDate;

    private LocalDateTime createdAt;
    private UUID externalId;
    private Status status;
    private List<@Valid AddressDto> addresses = new ArrayList<>();
    private Map<String, Integer> scores;
    @JsonProperty("is_vip") private Boolean vip;
    @JsonIgnore private String internalNote;
    @Schema(example = "42") private Long loyaltyPoints;
    private Optional<String> nickname;

    public String getFullName() { return fullName; }

    public enum Status { ACTIVE, BLOCKED, PENDING_REVIEW }

    @Data
    public static class AddressDto {
        @NotBlank private String street;
        private String city;
        private String state;
    }
}
`;
  const { res, value, g } = gen('java', src, 'CreateCustomerRequest');
  const m = res.models.find((x) => x.name === 'CreateCustomerRequest')!;
  assert.equal(m.isDto, true);
  assert.equal(m.line, 8); // first annotation line (@Data), where the CodeLens goes
  assert.deepEqual(m.extends, ['BaseRequest']);
  assert.ok(g.unresolved.has('BaseRequest'));
  // snake_case via @JsonNaming, explicit names win
  assert.ok('full_name' in value);
  assert.ok('is_vip' in value);
  assert.ok(!('internal_note' in value));
  assert.ok(!('serial_version_u_i_d' in value) && !('serial_version_uid' in value));
  assert.ok(value.full_name.length >= 3 && value.full_name.length <= 60);
  assert.ok(isEmail(value.email));
  assert.match(value.zip_code, /^\d{5}-\d{3}$/);
  assert.match(value.cpf, /^\d{11}$/);
  assert.ok(Number.isInteger(value.age) && value.age >= 18 && value.age <= 99);
  assert.ok(value.monthly_income > 0 && value.monthly_income <= 999999);
  assert.match(value.birth_date, /^\d{2}\/\d{2}\/\d{4}$/);
  assert.match(value.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
  assert.ok(isUuid(value.external_id));
  assert.ok(['ACTIVE', 'BLOCKED', 'PENDING_REVIEW'].includes(value.status));
  assert.ok(Array.isArray(value.addresses) && value.addresses.length >= 1);
  assert.equal(typeof value.addresses[0].street, 'string');
  assert.equal(value.loyalty_points, 42);
  assert.equal(typeof value.nickname, 'string');
  assert.equal(typeof Object.values(value.scores)[0], 'number');
});

test('Java: records and service classes', () => {
  const src = `
public record ProductDto(
    @NotBlank String name,
    @Positive BigDecimal price,
    @Size(min = 1, max = 2) List<String> tags,
    Category category
) {}

record Category(Long id, String name) {}

@Service
@RequiredArgsConstructor
public class ProductService {
    private final ProductRepository repository;
    public ProductDto find(Long id) { return null; }
}
`;
  const { res, value } = gen('java', src, 'ProductDto');
  assert.equal(res.models.find((m) => m.name === 'ProductService')!.isDto, false);
  assert.equal(res.models.find((m) => m.name === 'ProductDto')!.isDto, true);
  assert.ok(value.price > 0);
  assert.ok(value.tags.length >= 1 && value.tags.length <= 2);
  assert.equal(typeof value.category.id, 'number');
});

test('Python: Pydantic v2 / FastAPI schema', () => {
  const src = `
from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from typing import Annotated, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, HttpUrl
from pydantic.alias_generators import to_camel


class Role(str, Enum):
    ADMIN = "admin"
    USER = "user"


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class Address(BaseModel):
    street: str
    zip_code: str = Field(..., pattern=r"^\\d{5}-\\d{3}$")
    city: str | None = None


class UserCreate(CamelModel):
    """Payload to create a user."""

    full_name: str = Field(..., min_length=3, max_length=50)
    email: EmailStr
    age: Annotated[int, Field(ge=18, le=65)]
    salary: Decimal = Field(gt=0, decimal_places=2)
    role: Role = Role.USER
    plan: Literal["free", "pro"]
    website: Optional[HttpUrl] = None
    birth_date: date
    tags: list[str] = Field(default_factory=list, max_length=2)
    addresses: list[Address]
    external_id: UUID
    nickname: str = Field(alias="nick")
    created_at: datetime

    def greet(self) -> str:
        return self.full_name
`;
  const { res, value } = gen('python', src, 'UserCreate');
  const m = res.models.find((x) => x.name === 'UserCreate')!;
  assert.equal(m.isDto, true);
  assert.deepEqual(m.extends, ['CamelModel']);
  assert.ok('fullName' in value, JSON.stringify(value));
  assert.ok(value.fullName.length >= 3 && value.fullName.length <= 50);
  assert.ok(isEmail(value.email));
  assert.ok(value.age >= 18 && value.age <= 65);
  assert.ok(value.salary > 0);
  assert.ok(['admin', 'user'].includes(value.role));
  assert.ok(['free', 'pro'].includes(value.plan));
  assert.match(value.birthDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(value.tags.length <= 2);
  assert.match(value.addresses[0].zip_code, /^\d{5}-\d{3}$/); // Address is not a CamelModel
  assert.ok(isUuid(value.externalId));
  assert.ok('nick' in value);
  assert.equal(res.enums[0].name, 'Role');
});

test('Python: optional fields can be omitted; dataclass and marshmallow', () => {
  const src = `
@dataclass
class Item:
    name: str
    price: float
    note: Optional[str] = None

class ItemSchema(Schema):
    name = fields.Str(required=True, validate=validate.Length(max=10))
    email = fields.Email()
    tags = fields.List(fields.Str())
    owner = fields.Nested("OwnerSchema")
`;
  const { value } = gen('python', src, 'Item', { optionalFields: 'omit' });
  assert.deepEqual(Object.keys(value).sort(), ['name', 'price']);
  const ms = gen('python', src, 'ItemSchema').value;
  assert.ok(ms.name.length <= 10);
  assert.ok(isEmail(ms.email));
  assert.ok(Array.isArray(ms.tags));
});

test('TypeScript: NestJS DTO with class-validator and Swagger', () => {
  const src = `
import { ApiProperty } from '@nestjs/swagger';

export enum OrderStatus { PENDING = 'pending', PAID = 'paid' }

export class CreateOrderDto {
  @ApiProperty({ example: 'ORD-001' })
  @IsString()
  code: string;

  @IsEmail()
  customerEmail: string;

  @IsInt()
  @Min(1)
  @Max(10)
  quantity: number;

  @IsEnum(OrderStatus)
  status: OrderStatus;

  @IsOptional()
  @Length(5, 20)
  note?: string;

  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];

  shipping: { street: string; city: string };

  metadata?: Record<string, string>;

  createdAt: Date;

  private secret: string;

  total(): number {
    return 0;
  }
}

export interface OrderItemDto {
  productId: string;
  unitPrice: number;
  kind: 'physical' | 'digital';
}

export type Status = 'a' | 'b';
export type Pagination = {
  page: number;
  perPage: number;
};
`;
  const { res, value } = gen('typescript', src, 'CreateOrderDto');
  assert.equal(value.code, 'ORD-001');
  assert.ok(isEmail(value.customerEmail));
  assert.ok(Number.isInteger(value.quantity) && value.quantity >= 1 && value.quantity <= 10);
  assert.ok(['pending', 'paid'].includes(value.status));
  assert.ok(value.note.length >= 5 && value.note.length <= 20);
  assert.ok(isUuid(value.items[0].productId));
  assert.ok(['physical', 'digital'].includes(value.items[0].kind));
  assert.equal(typeof value.shipping.city, 'string');
  assert.ok(!('secret' in value));
  assert.ok(!('total' in value));
  assert.match(value.createdAt, /Z$/);
  assert.ok(res.models.some((m) => m.name === 'Pagination' && m.isDto));
  assert.ok(res.aliases.some((a) => a.name === 'Status'));
});

test('C#: ASP.NET DTO and record', () => {
  const src = `
namespace Api.Dtos;

public class CreateUserRequest
{
    [Required]
    [StringLength(50, MinimumLength = 3)]
    public string FullName { get; set; } = string.Empty;

    [EmailAddress]
    public string Email { get; init; }

    [Range(18, 60)]
    public int Age { get; set; }

    [JsonPropertyName("phone_number")]
    [Phone]
    public string? Phone { get; set; }

    public List<string> Tags { get; set; } = new();
    public DateTime BirthDate { get; set; }
    public Guid Id { get; set; }
    public UserRole Role { get; set; }

    [JsonIgnore]
    public string Hidden { get; set; }

    private string Secret { get; set; }

    public string Display => FullName;
}

public enum UserRole { Admin, Member }

public record AddressDto(string Street, [property: MaxLength(8)] string ZipCode, int Number = 0);

public class UsersController : ControllerBase { public string Foo { get; set; } }
`;
  const { res, value } = gen('csharp', src, 'CreateUserRequest');
  assert.ok(value.fullName.length >= 3 && value.fullName.length <= 50, JSON.stringify(value));
  assert.ok(isEmail(value.email));
  assert.ok(value.age >= 18 && value.age <= 60);
  assert.ok('phone_number' in value);
  assert.ok(['Admin', 'Member'].includes(value.role));
  assert.ok(!('hidden' in value) && !('secret' in value) && !('display' in value));
  assert.ok(isUuid(value.id));
  const addr = gen('csharp', src, 'AddressDto').value;
  assert.ok(addr.zipCode.length <= 8);
  assert.equal(res.models.find((m) => m.name === 'UsersController')!.isDto, false);
});

test('Kotlin: data class with annotations', () => {
  const src = `
data class SignupRequest(
    @field:NotBlank @field:Size(max = 30) val username: String,
    @field:Email val email: String,
    val age: Int? = null,
    @JsonProperty("accept_terms") val acceptTerms: Boolean,
    val roles: List<Role> = emptyList(),
    val address: Address,
)

data class Address(val street: String, val zipCode: String)

enum class Role { ADMIN, USER }
`;
  const { value, res } = gen('kotlin', src, 'SignupRequest');
  assert.ok(value.username.length <= 30);
  assert.ok(isEmail(value.email));
  assert.equal(typeof value.accept_terms, 'boolean');
  assert.ok(value.roles.every((r: string) => ['ADMIN', 'USER'].includes(r)));
  assert.equal(typeof value.address.street, 'string');
  assert.equal(res.models.find((m) => m.name === 'SignupRequest')!.isDto, true);
});

test('Go: struct with json and validate tags', () => {
  const src = `
package dto

type Status string

const (
	StatusActive  Status = "active"
	StatusBlocked Status = "blocked"
)

type CreateUserInput struct {
	Name     string    \`json:"name" validate:"required,min=3,max=40"\`
	Email    string    \`json:"email" binding:"required,email"\`
	Age      int       \`json:"age" validate:"gte=18,lte=70"\`
	Role     string    \`json:"role" validate:"oneof=admin user"\`
	Status   Status    \`json:"status"\`
	Tags     []string  \`json:"tags,omitempty"\`
	Birth    time.Time \`json:"birth_date"\`
	Manager  *User     \`json:"manager,omitempty"\`
	Password string    \`json:"-"\`
	internal string
	Address  struct {
		City string \`json:"city"\`
	} \`json:"address"\`
	BaseModel
}

type User struct {
	ID   uuid.UUID \`json:"id"\`
	Name string
}
`;
  const { value, res } = gen('go', src, 'CreateUserInput');
  assert.ok(value.name.length >= 3 && value.name.length <= 40);
  assert.ok(isEmail(value.email));
  assert.ok(value.age >= 18 && value.age <= 70);
  assert.ok(['admin', 'user'].includes(value.role));
  assert.ok(['active', 'blocked'].includes(value.status));
  assert.ok(!('Password' in value) && !('password' in value) && !('internal' in value));
  assert.ok(isUuid(value.manager.id));
  assert.equal(typeof value.manager.Name, 'string');
  assert.equal(typeof value.address.city, 'string');
  assert.deepEqual(res.models.find((m) => m.name === 'CreateUserInput')!.extends, ['BaseModel']);
});

test('seed makes output deterministic; registry reports missing types', () => {
  const src = `public class A { private B b; private String name; }`;
  const a = gen('java', src, 'A').value;
  const b = gen('java', src, 'A').value;
  assert.deepEqual(a, b);
  const reg = new Registry();
  reg.add(parseSource('java', src));
  assert.deepEqual(reg.missing('A'), ['B']);
});

test('self-referencing models stop instead of recursing forever', () => {
  const src = `
class Category(BaseModel):
    name: str
    parent: Optional["Category"] = None
    children: list["Category"] = []
`;
  const { value } = gen('python', src, 'Category');
  assert.equal(value.parent, null);
  assert.deepEqual(value.children, []);
});

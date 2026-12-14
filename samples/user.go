
package dto

type Status string

const (
	StatusActive  Status = "active"
	StatusBlocked Status = "blocked"
)

type CreateUserInput struct {
	Name     string    `json:"name" validate:"required,min=3,max=40"`
	Email    string    `json:"email" binding:"required,email"`
	Age      int       `json:"age" validate:"gte=18,lte=70"`
	Role     string    `json:"role" validate:"oneof=admin user"`
	Status   Status    `json:"status"`
	Tags     []string  `json:"tags,omitempty"`
	Birth    time.Time `json:"birth_date"`
	Manager  *User     `json:"manager,omitempty"`
	Password string    `json:"-"`
	internal string
	Address  struct {
		City string `json:"city"`
	} `json:"address"`
	BaseModel
}

type User struct {
	ID   uuid.UUID `json:"id"`
	Name string
}
